import assert from 'node:assert/strict'
import { test, mock } from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { watch, nextTick } from 'vue'
import { useThreadStore } from '../src/store/thread'
import { useUsageStore } from '../src/store/usage'
import { transport } from '../src/services/transport'
import { useApprovalStore } from '../src/store/approval'

test('恢复无消息的会话后可发送首条消息，复用原会话且不创建空记录', async (context) => {
  setActivePinia(createPinia())
  const store = useThreadStore()
  const requests: string[] = []

  context.mock.method(transport, 'request', async (action, payload) => {
    requests.push(action)

    if (action === 'thread.resume') {
      return {
        thread: {
          id: 'empty-thread',
          projectId: 'project',
          name: '新聊天',
          updatedAt: 0,
          turns: [],
        },
        activeTurnId: '',
        approvals: [],
      }
    }

    assert.equal(action, 'turn.start')

    assert.equal((payload as { threadId: string }).threadId, 'empty-thread')

    return { id: 'first-turn', status: 'inProgress', items: [] }
  })

  assert.equal(await store.open('project', 'empty-thread'), true)

  assert.deepEqual(store.current?.turns, [])

  assert.equal(store.busy, false)

  assert.equal(store.error, '')

  assert.equal(await store.send('第一条问题'), true)

  assert.equal(store.current?.id, 'empty-thread')

  assert.deepEqual(requests, ['thread.resume', 'turn.start'])
})

test('旧快照标题仍为新会话时，第二次发送仍取第一条问题生成标题', async (context) => {
  setActivePinia(createPinia())
  const store = useThreadStore()

  store.current = {
    id: 'thread',
    projectId: 'project',
    name: '新会话',
    updatedAt: 0,
    turns: [
      {
        id: 'first',
        status: 'completed',
        items: [{ id: 'first-user', type: 'userMessage', text: '第一个问题' }],
      },
    ],
  }

  context.mock.method(transport, 'request', async () => ({
    id: 'second',
    status: 'inProgress',
    items: [],
  }))

  assert.equal(await store.send('第二个问题'), true)

  assert.equal(store.current.name, '第一个问题')
})

for (const name of ['第一个问题', '手动标题', '新会话']) {
  test('占位标题快照不能覆盖首条问题或手动标题：' + name, async (context) => {
    setActivePinia(createPinia())
    const store = useThreadStore()

    store.current = {
      id: 'thread',
      projectId: 'project',
      name,
      updatedAt: 0,
      turns: [
        {
          id: 'first',
          status: 'completed',
          items: [
            { id: 'first-user', type: 'userMessage', text: '第一个问题' },
          ],
        },
      ],
    }

    context.mock.method(transport, 'request', async () => ({
      thread: {
        ...JSON.parse(JSON.stringify(store.current)),
        name: '新会话',
      },
      activeTurnId: '',
      approvals: [],
    }))

    assert.equal(await store.refresh(), true)

    assert.equal(store.current.name, name === '手动标题' ? name : '第一个问题')
  })
}

test('记忆通知和其他带轮次 ID 的事件不会生成空白进行中轮次', async (context) => {
  setActivePinia(createPinia())
  const store = useThreadStore()
  const previousTurn = {
    id: 'completed',
    status: 'completed',
    items: [{ id: 'reply', type: 'agentMessage', text: '已完成' }],
  }

  store.current = {
    id: 'thread',
    projectId: 'project',
    name: '聊天',
    updatedAt: 0,
    turns: [previousTurn],
  }

  context.mock.method(transport, 'request', async () => ({
    thread: { ...store.current!, name: '恢复后的聊天' },
    activeTurnId: '',
    approvals: [],
  }))

  const refreshing = store.refresh()

  for (const state of ['saving', 'saved']) {
    store.applyEvent({
      version: 1,
      type: 'event',
      action: 'soul.activity',
      payload: { threadId: 'thread', turnId: 'pending', state },
    })
  }

  assert.equal(await refreshing, true)

  assert.equal(store.current.name, '恢复后的聊天')

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'workspace.other',
    payload: { threadId: 'thread', turnId: 'pending' },
  })

  assert.deepEqual(store.current.turns, [previousTurn])

  assert.equal(store.busy, false)

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.started',
    payload: { threadId: 'thread', turn: { id: 'pending', items: [] } },
  })

  assert.equal(store.current.turns.at(-1)?.id, 'pending')

  assert.equal(store.busy, true)
})

test('模型自动重试逐次显示在会话内，恢复后更新状态，最终失败保留错误', () => {
  const store = activeStore()

  for (const retryAttempt of [1, 2, 3]) {
    store.applyEvent({
      version: 1,
      type: 'event',
      action: 'turn.error',
      payload: {
        threadId: 'thread',
        turnId: 'turn',
        willRetry: true,
        retryAttempt,
        message: 'Reconnecting... ' + retryAttempt + '/5',
      },
    })

    assert.equal(store.error, '')

    assert.equal(store.activeTurnId, 'turn')

    assert.equal(store.busy, true)

    assert.equal(
      store.current!.turns[0].items.filter((item) => item.type === 'retry')
        .length,
      1,
    )

    assert.equal(
      store.current!.turns[0].items.at(-1)?.text,
      '正在重试 ' + retryAttempt,
    )
  }

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.delta',
    payload: {
      threadId: 'thread',
      turnId: 'turn',
      itemId: 'command',
      type: 'commandExecution',
      delta: '仍在执行',
    },
  })

  assert.equal(
    store.current!.turns[0].items.find((item) => item.type === 'retry')?.status,
    'inProgress',
  )

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.delta',
    payload: {
      threadId: 'thread',
      turnId: 'turn',
      itemId: 'reply',
      type: 'agentMessage',
      delta: '已恢复',
    },
  })

  assert.equal(
    store.current!.turns[0].items.find((item) => item.type === 'retry')?.text,
    '重试成功',
  )

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.error',
    payload: {
      threadId: 'thread',
      turnId: 'old-turn',
      willRetry: true,
      retryAttempt: 8,
    },
  })

  assert.equal(store.current!.turns.length, 1)

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.error',
    payload: {
      threadId: 'thread',
      turnId: 'turn',
      willRetry: false,
      message: '连接重试已耗尽',
    },
  })

  assert.equal(store.error, '连接重试已耗尽')

  assert.equal(
    store.current!.turns[0].items.find((item) => item.type === 'retry')?.status,
    'failed',
  )
})

test('下一轮选择与活动轮次来源独立，开始和完成事件保留实际模型并更新运行状态', () => {
  const store = activeStore()

  store.current!.turns = []

  store.activeTurnId = ''

  store.current!.execution = { provider: 'grok', model: 'next-model' }

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.started',
    payload: {
      threadId: 'thread',
      turn: {
        id: 'running',
        status: 'inProgress',
        items: [],
        execution: { provider: 'codex', model: 'running-model' },
      },
    },
  })

  assert.equal(store.current!.sourceProvider, 'codex')

  assert.equal(store.current!.running, true)

  assert.equal(store.current!.turns[0].execution?.model, 'running-model')

  assert.equal(store.current!.execution.model, 'next-model')

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.completed',
    payload: {
      threadId: 'thread',
      turn: {
        id: 'running',
        status: 'completed',
        items: [],
        execution: { provider: 'codex', model: 'running-model' },
      },
    },
  })

  assert.equal(store.current!.running, false)

  assert.equal(store.current!.turns[0].execution?.model, 'running-model')

  assert.equal(store.current!.execution.model, 'next-model')
})

test('任务时间在开始和结束事件中保留，重复完成不重置耗时，CLI 时间优先', (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 1700000000000 })
  const store = activeStore()

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.started',
    payload: {
      threadId: 'thread',
      turn: { id: 'turn', status: 'inProgress', items: [] },
    },
  })

  assert.equal(store.current!.turns[0].startedAt, 1700000000000)

  context.mock.timers.tick(188000)
  const completed = {
    version: 1 as const,
    type: 'event' as const,
    action: 'turn.completed',
    payload: {
      threadId: 'thread',
      turn: { id: 'turn', status: 'completed', items: [] },
    },
  }

  store.applyEvent(completed)

  assert.equal(store.current!.turns[0].completedAt, 1700000188000)

  context.mock.timers.tick(10000)

  store.applyEvent(completed)

  assert.equal(store.current!.turns[0].completedAt, 1700000188000)

  store.applyEvent({
    ...completed,
    payload: {
      threadId: 'thread',
      turn: {
        ...completed.payload.turn,
        startedAt: 1699999999990,
        completedAt: 1700000187990,
        durationMs: 188123,
      },
    },
  })

  assert.equal(store.current!.turns[0].startedAt, 1699999999990)

  assert.equal(store.current!.turns[0].completedAt, 1700000187990)

  assert.equal(store.current!.turns[0].durationMs, 188123)
})

test('普通打开不覆盖，手动获取才请求覆盖并完整采用桌面快照', async (context) => {
  const store = activeStore()
  const snapshot = {
    thread: {
      id: 'thread',
      projectId: 'project',
      name: '桌面名称',
      updatedAt: 1,
      turns: [
        {
          id: 'turn',
          status: 'completed',
          items: [{ id: 'desktop', type: 'userMessage', text: '桌面内容' }],
        },
      ],
    },
    activeTurnId: '',
    approvals: [],
    forceReloaded: true,
    compacting: false,
  }
  const requested: { action: string; payload: unknown }[] = []

  context.mock.method(
    transport,
    'request',
    async (action: string, payload: unknown) => {
      requested.push({ action, payload })

      return {
        ...structuredClone(snapshot),
        forceReloaded: (payload as { forceReload: boolean }).forceReload,
      }
    },
  )

  assert.equal(await store.open('project', 'thread'), true)

  assert.equal(requested[0].action, 'thread.resume')

  assert.equal(
    (requested[0].payload as { forceReload: boolean }).forceReload,
    false,
  )

  assert.equal(await store.open('project', 'thread', false, true), true)

  assert.equal(
    (requested[1].payload as { forceReload: boolean }).forceReload,
    true,
  )

  assert.deepEqual(
    store.current!.turns[0].items.map((item) => item.text),
    ['桌面内容'],
  )

  assert.equal(store.current!.name, '桌面名称')

  assert.equal(store.activeTurnId, '')

  await store.open('project', 'thread', true)

  assert.equal(requested[2].action, 'thread.archiveRead')

  assert.equal(
    (requested[2].payload as { forceReload: boolean }).forceReload,
    false,
  )
})

for (const running of [false, true]) {
  test(`手动获取${running ? '运行中' : '缺失的桌面'}会话失败时保留当前历史并提示原因`, async (context) => {
    const store = activeStore()
    const current = store.current

    context.mock.method(transport, 'request', async () => ({
      thread: {
        id: 'thread',
        projectId: 'project',
        name: '旧快照',
        turns: [],
        updatedAt: 0,
        running,
      },
      activeTurnId: running ? 'turn' : '',
      approvals: [],
      forceReloaded: false,
    }))

    assert.equal(await store.open('project', 'thread', false, true), false)

    assert.equal(store.current, current)

    assert.match(
      store.error,
      running ? new RegExp('正在运行') : new RegExp('未获取到桌面会话'),
    )

    assert.equal(store.opening, false)
  })
}

/** 建立正在执行的会话，验证引导确认和真实事件之间的时序。 */
function activeStore() {
  setActivePinia(createPinia())
  const store = useThreadStore()

  store.current = {
    id: 'thread',
    projectId: 'project',
    name: '测试',
    updatedAt: 0,
    turns: [
      {
        id: 'turn',
        status: 'inProgress',
        items: [{ id: 'initial', type: 'userMessage', text: '原始要求' }],
      },
    ],
  }

  store.activeTurnId = 'turn'

  return store
}

/** 发起当前会话的操作，便于控制响应与会话切换的时序。
 * @param store 当前会话状态。
 * @param action 待测试的操作名称。
 */
function startPendingOperation(
  store: ReturnType<typeof useThreadStore>,
  action: 'steering' | 'interrupting' | 'approvalBusy' | 'questionBusy',
) {
  const threadId = store.current!.id

  if (action === 'steering') {
    return store.steer('补充要求', store.activeTurnId)
  }

  if (action === 'interrupting') {
    return store.stop()
  }

  if (action === 'approvalBusy') {
    return store.approve(
      {
        id: 'approval',
        threadId,
        turnId: store.activeTurnId,
        kind: 'command',
        description: '运行命令',
      },
      'accept',
    )
  }
  const question = {
    id: 'question',
    threadId,
    turnId: store.activeTurnId,
    itemId: 'item',
    questions: [],
  }

  store.questions = [question]

  return store.answer(question, {})
}

for (const action of [
  'steering',
  'interrupting',
  'approvalBusy',
  'questionBusy',
] as const) {
  test(`切换会话清除旧 ${action} 状态，迟到响应不解除新操作的忙碌状态`, async (context) => {
    const store = activeStore()
    const responses: ((value: unknown) => void)[] = []

    context.mock.method(transport, 'request', async (method) => {
      if (method === 'thread.resume') {
        return {
          thread: {
            ...store.current!,
            id: 'other',
            turns: [{ id: 'next', status: 'inProgress', items: [] }],
          },
          activeTurnId: 'next',
          approvals: [],
        }
      }

      return new Promise((resolve) => responses.push(resolve))
    })
    const previous = startPendingOperation(store, action)

    assert.ok(store[action])

    await store.open('project', 'other')

    assert.equal(Boolean(store[action]), false)
    const pending = startPendingOperation(store, action)

    assert.ok(store[action])

    responses[0]({})

    await previous

    assert.ok(store[action])

    responses[1]({})

    await pending

    assert.equal(Boolean(store[action]), false)
  })

  test(`会话切换失败后旧 ${action} 请求仍能解除忙碌状态`, async (context) => {
    const store = activeStore()
    let finish!: (value: unknown) => void

    context.mock.method(transport, 'request', async (method) => {
      if (method === 'thread.resume') {
        throw new Error('读取失败')
      }

      return new Promise((resolve) => {
        finish = resolve
      })
    })
    const pending = startPendingOperation(store, action)

    await store.open('project', 'other')

    assert.equal(store.current!.id, 'thread')

    finish({})

    await pending

    assert.equal(Boolean(store[action]), false)
  })
}

test('静默同步不显示恢复状态，内容相同保留所有对象和修订号，仅更新元数据', async (context) => {
  const store = activeStore()

  store.current!.readOnly = true

  store.diff = '已有代码变更'
  const thread = store.current!
  const turns = thread.turns
  const turn = turns[0]
  const items = turn.items
  const item = items[0]
  const revision = store.contentRevision
  let finish!: () => void
  const snapshot = JSON.parse(JSON.stringify(thread))

  snapshot.updatedAt = 123

  snapshot.turns[0].items[0] = { text: item.text, type: item.type, id: item.id }

  context.mock.method(transport, 'request', async () => {
    await new Promise<void>((resolve) => {
      finish = resolve
    })

    return { thread: snapshot, activeTurnId: '', approvals: [] }
  })

  const pending = store.refreshReadOnly()

  assert.equal(store.opening, false)

  assert.equal(store.current, thread)

  finish()

  await pending

  assert.equal(store.current, thread)

  assert.equal(store.current!.turns, turns)

  assert.equal(store.current!.turns[0], turn)

  assert.equal(store.current!.turns[0].items, items)

  assert.equal(store.current!.turns[0].items[0], item)

  assert.equal(store.contentRevision, revision)

  assert.equal(store.current!.updatedAt, 123)

  assert.equal(store.diff, '已有代码变更')
})

test('切换执行模型后丢弃迟到的旧只读快照，保留新模型和可写状态', async (context) => {
  const store = activeStore()
  const thread = store.current!

  thread.execution = { provider: 'deepseek', model: 'deepseek-model' }

  thread.executionRevision = 1
  const snapshot = JSON.parse(JSON.stringify(thread))

  snapshot.readOnly = true
  let finish!: () => void

  context.mock.method(transport, 'request', async () => {
    await new Promise<void>((resolve) => {
      finish = resolve
    })

    return { thread: snapshot, activeTurnId: '', approvals: [] }
  })
  const pending = store.refresh()

  thread.execution = { provider: 'codex', model: 'gpt-6.1-sol' }

  thread.executionRevision = 2

  thread.readOnly = false

  finish()

  assert.equal(await pending, false)

  assert.equal(store.current, thread)

  assert.equal(thread.readOnly, false)

  assert.equal(thread.executionRevision, 2)

  assert.equal(thread.execution.model, 'gpt-6.1-sol')

  assert.equal(store.activeTurnId, 'turn')
})

test('恢复只读会话时实时输出不会阻止解除旧只读，滞后正文仍被丢弃', async (context) => {
  const store = activeStore()
  const thread = store.current!

  thread.readOnly = true
  const snapshot = JSON.parse(JSON.stringify(thread))

  snapshot.readOnly = false
  let finish!: () => void

  context.mock.method(transport, 'request', async () => {
    await new Promise<void>((resolve) => {
      finish = resolve
    })

    return { thread: snapshot, activeTurnId: '', approvals: [] }
  })
  const pending = store.refreshReadOnly()

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.delta',
    payload: {
      threadId: thread.id,
      turnId: 'turn',
      itemId: 'live-reply',
      delta: '实时回复',
    },
  })

  finish()

  await pending

  assert.equal(thread.readOnly, false)

  assert.equal(store.activeTurnId, 'turn')

  assert.equal(thread.turns[0].items.at(-1)?.text, '实时回复')
})

for (const state of ['occupied', 'released', 'archived'] as const) {
  test(`只读会话后台恢复订阅，保留聊天对象与真实占用、归档限制：${state}`, async (context) => {
    const store = activeStore()
    const thread = store.current!
    const readOnly = state !== 'released'

    thread.readOnly = true

    thread.archived = state === 'archived'

    context.mock.method(transport, 'request', async (action) => {
      assert.equal(
        action,
        state === 'archived' ? 'thread.archiveRead' : 'thread.resume',
      )

      return {
        thread: { ...thread, readOnly },
        activeTurnId: 'turn',
        approvals: [],
      }
    })

    await store.refreshReadOnly()

    assert.equal(store.current, thread)

    assert.equal(thread.readOnly, readOnly)

    assert.equal(store.opening, false)
  })
}

for (const resume of [false, true]) {
  test(`静默${resume ? '恢复订阅' : '读取快照'}遇到会话锁时保留聊天和既有错误，下次成功同步清除旧忙碌提示`, async (context) => {
    const store = activeStore()
    const thread = store.current!
    const request = context.mock.method(transport, 'request', async () => {
      throw new Error('会话正在处理，请稍后重试')
    })

    assert.equal(await store.refresh(resume), false)

    assert.equal(store.error, '')

    assert.equal(store.current, thread)

    store.error = '文件保存失败'

    assert.equal(await store.refresh(resume), false)

    assert.equal(store.error, '文件保存失败')

    store.error = '会话正在处理，请稍后重试'

    request.mock.mockImplementation(async () => ({
      thread: JSON.parse(JSON.stringify(thread)),
      activeTurnId: 'turn',
      approvals: [],
    }))

    assert.equal(await store.refresh(resume), true)

    assert.equal(store.error, '')

    request.mock.mockImplementation(async () => {
      throw new Error('会话文件读取失败')
    })

    assert.equal(await store.refresh(resume), false)

    assert.equal(store.error, '会话文件读取失败')
  })
}

test('静默同步只更新变化的消息，保留未变化的轮次、提问和附件', async (context) => {
  const store = activeStore()

  store.current!.turns.unshift({
    id: 'previous',
    status: 'completed',
    items: [],
  })

  store.current!.turns[1].items.push({
    id: 'reply',
    type: 'agentMessage',
    text: '旧回复',
  })
  const thread = store.current!
  const previous = thread.turns[0]
  const input = thread.turns[1].items[0]
  const snapshot = JSON.parse(JSON.stringify(thread))

  snapshot.turns[1].items[1].text = '新回复'

  context.mock.method(transport, 'request', async () => ({
    thread: snapshot,
    activeTurnId: 'turn',
    approvals: [],
  }))

  await store.refresh()

  assert.equal(store.current, thread)

  assert.equal(store.current!.turns[0], previous)

  assert.equal(store.current!.turns[1].items[0], input)

  assert.equal(store.current!.turns[1].items[1].text, '新回复')

  assert.equal(store.contentRevision, 1)

  assert.equal(store.opening, false)
})

test('手机不支持数组 at 时仍可同步完成和空会话，并结束压缩状态', async (context) => {
  const store = activeStore()
  const snapshot = JSON.parse(JSON.stringify(store.current))

  snapshot.turns[0].status = 'completed'

  const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'at')!

  Object.defineProperty(Array.prototype, 'at', {
    ...descriptor,
    value: undefined,
  })

  context.after(() => {
    Object.defineProperty(Array.prototype, 'at', descriptor)
  })

  context.mock.method(transport, 'request', async () => ({
    thread: snapshot,
    activeTurnId: '',
    approvals: [],
  }))

  store.compacting = true

  assert.equal(await store.refresh(), true)

  assert.equal(store.compacting, false)

  assert.equal(store.error, '')

  snapshot.turns = []

  assert.equal(await store.refresh(), true)

  assert.equal(store.current!.turns.length, 0)
})

test('静默请求期间收到实时增量，旧快照不能回退正文、任务或审批', async (context) => {
  const store = activeStore()
  const snapshot = JSON.parse(JSON.stringify(store.current))
  let finish!: () => void

  context.mock.method(transport, 'request', async () => {
    await new Promise<void>((resolve) => {
      finish = resolve
    })

    return { thread: snapshot, activeTurnId: '', approvals: [] }
  })
  const pending = store.refresh()

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.delta',
    payload: {
      threadId: 'thread',
      turnId: 'turn',
      itemId: 'reply',
      type: 'agentMessage',
      delta: '最新回复',
    },
  })

  finish()

  assert.equal(await pending, false)

  assert.equal(store.current!.turns[0].items[1].text, '最新回复')

  assert.equal(store.activeTurnId, 'turn')

  assert.deepEqual(useApprovalStore().queue, [])
})

test('流式增量仍在帧队列中时旧快照已失效，不能造成重复追加', async (context) => {
  const store = activeStore()
  const snapshot = JSON.parse(JSON.stringify(store.current))

  snapshot.turns[0].items.push({
    id: 'reply',
    type: 'agentMessage',
    text: '增量',
  })
  let finish!: () => void

  context.mock.method(transport, 'request', async () => {
    await new Promise<void>((resolve) => {
      finish = resolve
    })

    return { thread: snapshot, activeTurnId: 'turn', approvals: [] }
  })
  const pending = store.refresh()

  store.invalidateSnapshot('thread')

  finish()

  assert.equal(await pending, false)

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.delta',
    payload: {
      threadId: 'thread',
      turnId: 'turn',
      itemId: 'reply',
      type: 'agentMessage',
      delta: '增量',
    },
  })

  assert.equal(store.current!.turns[0].items[1].text, '增量')
})

for (const snapshotText of [undefined, '', '插件就是']) {
  test(`Codex 输出间歇同步到滞后快照（${snapshotText ?? '缺少正文项'}）时保留完整流式前缀`, async (context) => {
    const store = activeStore()
    const snapshot = JSON.parse(JSON.stringify(store.current))
    const prefix = '插件就是一个功能模块。\n\n**例子：'

    if (snapshotText !== undefined) {
      snapshot.turns[0].items.push({
        id: 'reply',
        type: 'agentMessage',
        text: snapshotText,
        status: 'inProgress',
      })
    }

    store.applyEvent({
      version: 1,
      type: 'event',
      action: 'turn.delta',
      payload: {
        threadId: 'thread',
        turnId: 'turn',
        itemId: 'reply',
        type: 'agentMessage',
        delta: prefix,
      },
    })

    context.mock.method(transport, 'request', async () => ({
      thread: snapshot,
      activeTurnId: 'turn',
      approvals: [],
    }))

    assert.equal(await store.refresh(), true)

    assert.equal(store.current!.turns[0].items[1]?.text, prefix)

    let observed = ''
    const stop = watch(
      () => store.current!.turns[0].items[1]?.text,
      (text) => {
        observed = text || ''
      },
    )

    context.after(stop)

    store.applyEvent({
      version: 1,
      type: 'event',
      action: 'turn.delta',
      payload: {
        threadId: 'thread',
        turnId: 'turn',
        itemId: 'reply',
        delta: '**任务结束后运行测试。',
      },
    })

    await nextTick()

    assert.equal(observed, prefix + '**任务结束后运行测试。')

    assert.equal(store.current!.turns[0].status, 'inProgress')
  })
}

test('Codex 迟到的开始项不清空流式正文，最终消息仍可纠正或缩短内容', () => {
  const store = activeStore()
  const event = {
    version: 1 as const,
    type: 'event' as const,
    action: 'turn.delta',
    payload: {
      threadId: 'thread',
      turnId: 'turn',
      itemId: 'reply',
      type: 'agentMessage',
      delta: '已经显示的完整前缀',
    },
  }

  store.applyEvent(event)

  const update = {
    ...event,
    action: 'turn.item',
    payload: {
      threadId: 'thread',
      turnId: 'turn',
      item: {
        id: 'reply',
        type: 'agentMessage',
        text: '',
        status: 'inProgress',
      },
    },
  }

  store.applyEvent(update)

  assert.equal(store.current!.turns[0].items[1].text, event.payload.delta)

  store.applyEvent({
    ...event,
    payload: { ...event.payload, delta: '和后续内容' },
  })

  assert.equal(
    store.current!.turns[0].items[1].text,
    event.payload.delta + '和后续内容',
  )

  store.applyEvent({
    ...update,
    payload: {
      ...update.payload,
      item: { ...update.payload.item, text: '最终修订', status: 'completed' },
    },
  })

  assert.equal(store.current!.turns[0].items[1].text, '最终修订')
})

test('活动快照接受更新或修订正文，完成快照可缩短正文并删除失效项', async (context) => {
  const store = activeStore()
  const turn = store.current!.turns[0]

  turn.items.push(
    { id: 'reply', type: 'agentMessage', text: '正文' },
    { id: 'reason', type: 'reasoning', text: '思考过程' },
  )

  const snapshot = JSON.parse(JSON.stringify(store.current))

  snapshot.turns[0].items[2].text = ''

  context.mock.method(transport, 'request', async () => ({
    thread: JSON.parse(JSON.stringify(snapshot)),
    activeTurnId: snapshot.turns[0].status === 'inProgress' ? 'turn' : '',
    approvals: [],
  }))

  for (const text of ['正文继续输出', '服务端修订正文']) {
    snapshot.turns[0].items[1].text = text

    await store.refresh()

    assert.equal(store.current!.turns[0].items[1].text, text)

    assert.equal(store.current!.turns[0].items[2].text, '思考过程')
  }

  snapshot.turns[0].status = 'completed'

  snapshot.turns[0].items[1].text = '服务端修订'

  snapshot.turns[0].items.pop()

  await store.refresh()

  assert.deepEqual(
    store.current!.turns[0].items.map((item) => item.text),
    ['原始要求', '服务端修订'],
  )

  assert.equal(store.busy, false)
})

test('静默请求期间可以发送新消息，迟到快照不会覆盖新任务', async (context) => {
  const store = activeStore()

  store.activeTurnId = ''

  store.current!.turns[0].status = 'completed'
  const snapshot = JSON.parse(JSON.stringify(store.current))
  let finish!: () => void

  context.mock.method(transport, 'request', async (action) => {
    if (action === 'turn.start') {
      return { id: 'new-turn', status: 'inProgress', items: [] }
    }

    await new Promise<void>((resolve) => {
      finish = resolve
    })

    return { thread: snapshot, activeTurnId: '', approvals: [] }
  })
  const pending = store.refresh()

  assert.equal(await store.send('新的提问'), true)

  finish()

  assert.equal(await pending, false)

  assert.equal(store.activeTurnId, 'new-turn')

  assert.equal(store.current!.turns.at(-1)?.items[0].text, '新的提问')
})

test('静默请求期间允许打开另一会话，旧结果不能覆盖新会话', async (context) => {
  const store = activeStore()
  const snapshot = JSON.parse(JSON.stringify(store.current))
  let finish!: () => void

  context.mock.method(transport, 'request', async (_action, payload) => {
    if ((payload as { threadId: string }).threadId === 'other') {
      return {
        thread: { ...snapshot, id: 'other', turns: [] },
        activeTurnId: '',
        approvals: [],
      }
    }

    await new Promise<void>((resolve) => {
      finish = resolve
    })

    return { thread: snapshot, activeTurnId: 'turn', approvals: [] }
  })
  const pending = store.refresh()

  await store.open('project', 'other')

  finish()

  assert.equal(await pending, false)

  assert.equal(store.current!.id, 'other')

  assert.equal(store.opening, false)
})

test('压缩入口与请求共同拦截活动任务、未结束快照及待处理操作', async (context) => {
  const store = activeStore()
  const request = context.mock.method(transport, 'request', async () => ({}))

  assert.equal(store.canCompact, false)

  assert.equal(await store.compact(), false)

  // 恢复会话时即使活动任务标识尚未同步，也不能压缩未结束的任务。
  store.activeTurnId = ''

  for (const status of ['starting', 'inProgress']) {
    store.current!.turns[0].status = status

    assert.equal(store.canCompact, false)

    assert.equal(await store.compact(), false)
  }

  store.current!.turns[0].status = 'completed'

  for (const state of [
    'opening',
    'sending',
    'steering',
    'interrupting',
    'compacting',
  ] as const) {
    store[state] = true

    assert.equal(store.canCompact, false)

    assert.equal(await store.compact(), false)

    store[state] = false
  }

  store.current!.readOnly = true

  assert.equal(store.canCompact, false)

  assert.equal(await store.compact(), false)

  store.reset()

  assert.equal(store.canCompact, false)

  assert.equal(await store.compact(), false)

  assert.equal(request.mock.callCount(), 0)
})

test('自动压缩执行项也阻止发送和引导，完成压缩项后恢复引导', async (context) => {
  const store = activeStore()
  const request = context.mock.method(transport, 'request', async () => ({}))

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.item',
    payload: {
      threadId: 'thread',
      turnId: 'turn',
      item: {
        id: 'auto-compact',
        type: 'contextCompaction',
        text: '',
        status: 'inProgress',
      },
    },
  })

  assert.equal(store.compacting, true)

  assert.equal(await store.send('消息'), false)

  assert.equal(await store.steer('引导', 'turn'), false)

  assert.equal(request.mock.callCount(), 0)

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.item',
    payload: {
      threadId: 'thread',
      turnId: 'turn',
      item: {
        id: 'auto-compact',
        type: 'contextCompaction',
        text: '',
        status: 'completed',
      },
    },
  })

  assert.equal(store.compacting, false)
})

test('任务结束后允许压缩，压缩期间拒绝重复请求并等待完成事件解锁', async (context) => {
  const store = activeStore()
  const request = context.mock.method(transport, 'request', async () => ({}))

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.completed',
    payload: {
      threadId: 'thread',
      turn: { id: 'turn', status: 'completed', items: [] },
    },
  })

  for (const status of ['completed', 'failed', 'interrupted']) {
    store.current!.turns[0].status = status

    assert.equal(store.canCompact, true)
  }

  assert.equal(await store.compact(), true)

  assert.equal(store.canCompact, false)

  assert.equal(await store.compact(), false)

  assert.equal(request.mock.callCount(), 1)

  assert.deepEqual(request.mock.calls[0].arguments, [
    'thread.compact',
    { projectId: 'project', threadId: 'thread' },
  ])

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.started',
    payload: {
      threadId: 'thread',
      turn: { id: 'compact-turn', status: 'inProgress', items: [] },
    },
  })

  assert.equal(store.canCompact, false)

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.completed',
    payload: {
      threadId: 'thread',
      turn: { id: 'compact-turn', status: 'completed', items: [] },
    },
  })

  assert.equal(store.canCompact, true)
})

test('主动压缩重开与前台回填后，电脑空闲状态收尾历史压缩标记并恢复发送', async (context) => {
  const store = activeStore()
  const snapshot = {
    id: 'thread',
    projectId: 'project',
    name: '测试',
    updatedAt: 0,
    running: false,
    turns: [
      {
        id: 'manual',
        status: 'inProgress',
        items: [
          {
            id: 'compaction',
            type: 'contextCompaction',
            text: '',
            status: 'inProgress',
          },
        ],
      },
    ],
  }
  let compacting = true
  let activeTurnId = 'manual'

  context.mock.method(transport, 'request', async () => {
    // 真实代理先广播查询状态，再返回快照；这条通知不能使自己的回填失效。
    store.applyEvent({
      version: 1,
      type: 'event',
      action: 'thread.status',
      payload: { threadId: 'thread', running: Boolean(activeTurnId) },
    })

    return {
      thread: JSON.parse(JSON.stringify(snapshot)),
      compacting,
      activeTurnId,
      approvals: [],
    }
  })

  await store.open('project', 'thread')

  assert.equal(store.compacting, true)

  compacting = false

  activeTurnId = ''

  await store.open('project', 'thread')

  assert.equal(store.compacting, false)

  assert.equal(store.busy, false)

  assert.equal(store.canCompact, true)

  assert.equal(store.current!.turns[0].items[0].status, 'completed')

  store.compacting = true

  store.current!.turns[0].status = 'inProgress'

  store.current!.turns[0].items[0].status = 'inProgress'

  assert.equal(await store.refresh(), true)

  assert.equal(store.compacting, false)

  assert.equal(store.busy, false)

  assert.equal(store.canCompact, true)

  context.mock.method(transport, 'request', async () => ({
    id: 'next',
    status: 'inProgress',
    items: [],
  }))

  assert.equal(await store.send('恢复正常发送'), true)
})

for (const status of ['completed', 'failed', 'interrupted']) {
  test(`普通任务丢失完成事件后，${status} 状态通知触发快照回填并解除处理状态`, async (context) => {
    const store = activeStore()
    const snapshot = JSON.parse(JSON.stringify(store.current))

    snapshot.running = false

    snapshot.turns[0].status = status

    snapshot.turns[0].items.push(
      {
        id: 'command',
        type: 'commandExecution',
        text: '$ test',
        status: 'failed',
      },
      {
        id: 'reply',
        type: 'agentMessage',
        text: '最终回复',
        status: 'completed',
      },
    )
    const request = context.mock.method(transport, 'request', async () => {
      store.applyEvent({
        version: 1,
        type: 'event',
        action: 'thread.status',
        payload: { threadId: 'thread', running: false },
      })

      return {
        thread: snapshot,
        activeTurnId: '',
        compacting: false,
        approvals: [],
      }
    })

    store.applyEvent({
      version: 1,
      type: 'event',
      action: 'thread.status',
      payload: { threadId: 'thread', turnId: 'turn', running: false, status },
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(request.mock.callCount(), 1)

    assert.equal(store.busy, false)

    assert.equal(store.activeTurnId, '')

    assert.equal(store.current!.turns[0].status, status)

    assert.equal(store.current!.turns[0].items[1].status, 'failed')

    assert.equal(store.current!.turns[0].items[2].text, '最终回复')
  })
}

test('只读轮询附带的列表状态不阻止回填压缩完成项和正文', async (context) => {
  const store = activeStore()

  store.current!.readOnly = true

  store.current!.turns[0].items.push({
    id: 'compact',
    type: 'contextCompaction',
    text: '',
    status: 'inProgress',
  })
  const snapshot = JSON.parse(JSON.stringify(store.current))

  snapshot.turns[0].status = 'completed'

  snapshot.turns[0].items[1].status = 'completed'

  snapshot.turns[0].items.push({
    id: 'reply',
    type: 'agentMessage',
    text: '最终回复',
  })

  context.mock.method(transport, 'request', async (action) => {
    assert.equal(action, 'thread.read')

    store.applyEvent({
      version: 1,
      type: 'event',
      action: 'thread.status',
      payload: { threadId: 'thread', running: false },
    })

    return {
      thread: snapshot,
      compacting: false,
      activeTurnId: '',
      approvals: [],
    }
  })

  assert.equal(await store.refresh(false), true)

  assert.equal(store.compacting, false)

  assert.equal(store.busy, false)

  assert.equal(store.current!.turns[0].items[1].status, 'completed')

  assert.equal(store.current!.turns[0].items[2].text, '最终回复')
})

test('查询期间的真实运行状态使旧空闲快照失效，不能提前解除压缩', async (context) => {
  const store = activeStore()
  const snapshot = JSON.parse(JSON.stringify(store.current))

  snapshot.turns[0].status = 'completed'

  store.compacting = true
  let finish!: () => void

  context.mock.method(transport, 'request', async () => {
    await new Promise<void>((resolve) => {
      finish = resolve
    })

    return {
      thread: snapshot,
      compacting: false,
      activeTurnId: '',
      approvals: [],
    }
  })
  const pending = store.refresh()

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'thread.status',
    payload: {
      threadId: 'thread',
      turnId: 'turn',
      status: 'inProgress',
      running: true,
    },
  })

  finish()

  assert.equal(await pending, false)

  assert.equal(store.compacting, true)

  assert.equal(store.activeTurnId, 'turn')

  assert.equal(store.current!.turns[0].status, 'inProgress')
})

test('只读会话活动状态不能因空活动任务标识被回填为结束', async (context) => {
  const store = activeStore()
  const snapshot = JSON.parse(JSON.stringify(store.current))

  snapshot.readOnly = true

  snapshot.running = true

  context.mock.method(transport, 'request', async () => ({
    thread: snapshot,
    compacting: false,
    activeTurnId: '',
    approvals: [],
  }))

  await store.refresh()

  assert.equal(store.current!.turns[0].status, 'inProgress')
})

test('本轮代码变更保留真实 diff 并通知视图更新，无数据时清空入口', () => {
  const store = activeStore()
  const previousRevision = store.contentRevision
  const diff = 'diff --git a/app.ts b/app.ts\n-old\n+new'

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.diff',
    payload: { threadId: 'thread', turnId: 'turn', diff },
  })

  assert.equal(store.diff, diff)

  assert.ok(store.contentRevision > previousRevision)

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.diff',
    payload: { threadId: 'other', turnId: 'turn', diff: 'wrong' },
  })

  assert.equal(store.diff, diff)

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.diff',
    payload: { threadId: 'thread', turnId: 'turn' },
  })

  assert.equal(store.diff, '')
})

test('新任务清除上一轮代码变更，旧任务迟到的 diff 不覆盖当前轮', () => {
  const store = activeStore()

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.diff',
    payload: { threadId: 'thread', turnId: 'turn', diff: '+old' },
  })

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.started',
    payload: {
      threadId: 'thread',
      turn: { id: 'next', status: 'inProgress', items: [] },
    },
  })

  assert.equal(store.diff, '')

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.diff',
    payload: { threadId: 'thread', turnId: 'next', diff: '+new' },
  })

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.diff',
    payload: { threadId: 'thread', turnId: 'turn', diff: '+late old' },
  })

  assert.equal(store.diff, '+new')
})

/** 模拟 CLI 延迟或重复发出的真实引导项。
 * @param store 正在执行的会话状态。
 * @param id CLI 生成的执行项标识。
 * @param text 引导输入内容。
 */
function guideEvent(
  store: ReturnType<typeof useThreadStore>,
  id: string,
  text = '追加要求',
) {
  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.item',
    payload: {
      threadId: 'thread',
      turnId: 'turn',
      item: { id, type: 'userMessage', text },
    },
  })
}

test('完成事件和重连快照的空正文不清除已有引导文字，切换会话不复用文字', async (context) => {
  const store = activeStore()
  const attachment = {
    id: 'image',
    name: '截图.png',
    size: 1,
    mime: 'image/png',
    kind: 'image' as const,
  }

  store.current!.turns[0].items.push({
    id: 'guide',
    type: 'userMessage',
    text: '完整引导\n第二行',
    attachments: [attachment],
  })

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.completed',
    payload: {
      threadId: 'thread',
      turn: {
        id: 'turn',
        status: 'completed',
        items: [
          {
            id: 'guide',
            type: 'userMessage',
            text: '',
            attachments: [attachment],
          },
        ],
      },
    },
  })

  assert.equal(store.current!.turns[0].items[1].text, '完整引导\n第二行')

  const request = context.mock.method(transport, 'request', async () => ({
    thread: {
      id: 'thread',
      projectId: 'project',
      name: '测试',
      updatedAt: 1,
      turns: [
        {
          id: 'turn',
          status: 'completed',
          items: [{ id: 'guide', type: 'userMessage', text: '' }],
        },
      ],
    },
    activeTurnId: '',
    approvals: [],
  }))

  await store.open('project', 'thread')

  assert.equal(store.current!.turns[0].items[0].text, '完整引导\n第二行')

  assert.equal(store.current!.turns[0].items[0].attachments?.[0].id, 'image')

  request.mock.mockImplementation(async () => ({
    thread: {
      ...store.current!,
      id: 'other',
      turns: [
        {
          id: 'turn',
          status: 'completed',
          items: [{ id: 'guide', type: 'userMessage', text: '' }],
        },
      ],
    },
    activeTurnId: '',
    approvals: [],
  }))

  await store.open('project', 'other')

  assert.equal(store.current!.turns[0].items[0].text, '')

  assert.equal(store.current!.turns[0].items[0].attachments, undefined)
})

for (const queued of [false, true]) {
  test(`统一会话恢复并自动刷新后可以${queued ? '引导电脑队列' : '直接引导'}，完整保留统一任务标识`, async (context) => {
    setActivePinia(createPinia())
    const store = useThreadStore()
    const turnId = 'binding-key_native-turn'
    const actions: string[] = []

    context.mock.method(transport, 'request', async (action, payload) => {
      actions.push(action)

      if (action === 'thread.resume' || action === 'thread.read') {
        return {
          thread: {
            id: 'unified-thread',
            projectId: 'project',
            name: '统一聊天',
            updatedAt: 1,
            turns: [
              {
                id: turnId,
                status: 'inProgress',
                items: [
                  {
                    id: 'binding-key_user',
                    type: 'userMessage',
                    text: '初始要求',
                  },
                ],
              },
            ],
          },
          activeTurnId: turnId,
          approvals: [],
          promptQueue: {
            threadId: 'unified-thread',
            revision: 1,
            acceptedIds: ['queued'],
            entries: [
              {
                id: 'queued',
                projectId: 'project',
                threadId: 'unified-thread',
                text: '追加要求',
                attachments: [],
                status: 'pending',
                error: '',
              },
            ],
          },
        }
      }

      assert.equal(action, queued ? 'promptQueue.steer' : 'turn.steer')

      assert.equal(
        (payload as { expectedTurnId: string }).expectedTurnId,
        turnId,
      )

      return queued
        ? {
            threadId: 'unified-thread',
            revision: 2,
            acceptedIds: ['queued'],
            entries: [],
          }
        : { turnId }
    })

    assert.equal(await store.open('project', 'unified-thread'), true)

    await store.refresh()

    assert.equal(store.activeTurnId, turnId)

    assert.equal(
      queued
        ? await store.steerQueued('queued', store.activeTurnId)
        : await store.steer('追加要求', store.activeTurnId),
      true,
    )

    assert.deepEqual(actions, [
      'thread.resume',
      'thread.resume',
      queued ? 'promptQueue.steer' : 'turn.steer',
    ])

    assert.equal(store.current!.turns[0].items[1].text, '追加要求')

    assert.equal(store.current!.turns[0].items[1].status, 'submitted')

    assert.equal(store.error, '')

    if (queued) {
      assert.equal(store.promptQueue!.entries.length, 0)
    }
  })
}

test('引导提交确认后立即显示，连续相同输入与迟到的真实事件分别只显示一次', async () => {
  const store = activeStore()
  const request = mock.method(transport, 'request', async () => ({
    turnId: 'turn',
  }))

  try {
    assert.equal(await store.steer('追加要求', 'turn'), true)

    assert.equal(store.current?.turns[0].items.length, 2)

    assert.equal(await store.steer('追加要求', 'turn'), true)

    assert.equal(store.current?.turns[0].items.length, 3)

    guideEvent(store, 'real-one')

    guideEvent(store, 'real-one')

    guideEvent(store, 'real-two')

    assert.deepEqual(
      store.current?.turns[0].items.map((item) => item.id),
      ['initial', 'real-one', 'real-two'],
    )
  } finally {
    request.mock.restore()
  }
})

test('已确认引导在滞后快照中持续显示，真实快照原位替换且迟到事件不重复', async (context) => {
  const store = activeStore()
  const snapshot = JSON.parse(JSON.stringify(store.current))
  const request = context.mock.method(transport, 'request', async () => ({
    turnId: 'turn',
  }))

  assert.equal(await store.steer('追加要求', 'turn'), true)

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.item',
    payload: {
      threadId: 'thread',
      turnId: 'turn',
      item: { id: 'after-guide', type: 'agentMessage', text: '继续执行' },
    },
  })

  request.mock.mockImplementation(async () => ({
    thread: JSON.parse(JSON.stringify(snapshot)),
    activeTurnId: 'turn',
    approvals: [],
  }))

  for (let index = 0; index < 3; index++) {
    assert.equal(await store.refresh(false), true)

    assert.deepEqual(
      store.current!.turns[0].items.map((item) => item.text),
      ['原始要求', '追加要求', '继续执行'],
    )

    assert.equal(store.current!.turns[0].items[1].status, 'submitted')
  }

  snapshot.turns[0].items.push(
    { id: 'after-guide', type: 'agentMessage', text: '继续执行' },
    { id: 'real-guide', type: 'userMessage', text: '追加要求' },
  )

  await store.refresh(false)

  assert.deepEqual(
    store.current!.turns[0].items.map((item) => item.id),
    ['initial', 'real-guide', 'after-guide'],
  )

  guideEvent(store, 'real-guide')

  assert.equal(store.current!.turns[0].items.length, 3)
})

test('相同引导逐条由快照确认，已存在的相同输入不消费下一条占位', async (context) => {
  const store = activeStore()
  const snapshot = JSON.parse(JSON.stringify(store.current))
  const request = context.mock.method(transport, 'request', async () => ({
    turnId: 'turn',
  }))

  await store.steer('追加要求', 'turn')

  await store.steer('追加要求', 'turn')

  request.mock.mockImplementation(async () => ({
    thread: JSON.parse(JSON.stringify(snapshot)),
    activeTurnId: 'turn',
    approvals: [],
  }))

  snapshot.turns[0].items.push({
    id: 'first-guide',
    type: 'userMessage',
    text: '追加要求',
  })

  await store.refresh(false)

  await store.refresh(false)

  assert.equal(store.current!.turns[0].items.length, 3)

  assert.equal(store.current!.turns[0].items[1].id, 'first-guide')

  assert.equal(store.current!.turns[0].items[2].status, 'submitted')

  snapshot.turns[0].items.push({
    id: 'second-guide',
    type: 'userMessage',
    text: '追加要求',
  })

  await store.refresh(false)

  assert.deepEqual(
    store.current!.turns[0].items.map((item) => item.id),
    ['initial', 'first-guide', 'second-guide'],
  )
})

test('原始输入与引导内容相同时，快照先确认原始占位并保留尚未回填的引导', async (context) => {
  const store = activeStore()

  store.current!.turns[0].items[0] = {
    id: 'user_turn',
    type: 'userMessage',
    text: '追加要求',
  }
  const snapshot = JSON.parse(JSON.stringify(store.current))
  const request = context.mock.method(transport, 'request', async () => ({
    turnId: 'turn',
  }))

  await store.steer('追加要求', 'turn')

  snapshot.turns[0].items[0].id = 'real-original'

  request.mock.mockImplementation(async () => ({
    thread: JSON.parse(JSON.stringify(snapshot)),
    activeTurnId: 'turn',
    approvals: [],
  }))

  await store.refresh(false)

  assert.equal(store.current!.turns[0].items.length, 2)

  assert.equal(store.current!.turns[0].items[0].id, 'real-original')

  assert.equal(store.current!.turns[0].items[1].status, 'submitted')
})

test('同会话重新打开时保留未回填的整轮引导，其他会话不继承占位', async (context) => {
  const store = activeStore()
  const snapshot = JSON.parse(JSON.stringify(store.current))
  const request = context.mock.method(transport, 'request', async () => ({
    turnId: 'turn',
  }))

  await store.steer('追加要求', 'turn')

  request.mock.mockImplementation(async () => ({
    thread: { ...snapshot, turns: [] },
    activeTurnId: 'turn',
    approvals: [],
  }))

  await store.open('project', 'thread')

  assert.equal(store.current!.turns[0].items.at(-1)?.text, '追加要求')

  request.mock.mockImplementation(async () => ({
    thread: { ...snapshot, id: 'other', turns: [] },
    activeTurnId: '',
    approvals: [],
  }))

  await store.open('project', 'other')

  assert.equal(store.current!.turns.length, 0)
})

test('引导在确认前立即显示提交状态，确认与真实事件逐步更新且失败移除占位', async (context) => {
  const store = activeStore()
  let resolve!: (value: { turnId: string }) => void
  const request = context.mock.method(
    transport,
    'request',
    () =>
      new Promise<{ turnId: string }>((complete) => {
        resolve = complete
      }),
  )
  const pending = store.steer('追加要求', 'turn')

  assert.equal(store.current!.turns[0].items.at(-1)?.status, 'sending')

  assert.equal(store.current!.turns[0].items.at(-1)?.text, '追加要求')

  assert.equal(store.steering, true)

  resolve({ turnId: 'turn' })

  assert.equal(await pending, true)

  assert.equal(store.current!.turns[0].items.at(-1)?.status, 'submitted')

  guideEvent(store, 'confirmed')

  assert.equal(store.current!.turns[0].items.length, 2)

  assert.equal(store.current!.turns[0].items.at(-1)?.id, 'confirmed')

  request.mock.mockImplementation(async () => {
    assert.equal(store.current!.turns[0].items.at(-1)?.status, 'sending')

    throw new Error('拒绝引导')
  })

  assert.equal(await store.steer('失败的引导', 'turn'), false)

  assert.equal(store.current!.turns[0].items.length, 2)

  assert.equal(store.steering, false)
})

for (const accepted of [true, false]) {
  test(
    '引导等待期间重开同会话后，迟到的' +
      (accepted ? '确认' : '拒绝') +
      '仍更新保留的占位',
    async (context) => {
      const store = activeStore()
      const snapshot = JSON.parse(JSON.stringify(store.current))
      let finish!: () => void

      context.mock.method(transport, 'request', async (action) => {
        if (action === 'turn.steer') {
          await new Promise<void>((resolve) => {
            finish = resolve
          })

          if (!accepted) {
            throw new Error('引导被拒绝')
          }

          return { turnId: 'turn' }
        }

        return { thread: snapshot, activeTurnId: 'turn', approvals: [] }
      })
      const pending = store.steer('追加要求', 'turn')

      await store.open('project', 'thread')

      assert.equal(store.current!.turns[0].items[1].status, 'sending')

      finish()

      assert.equal(await pending, accepted)

      if (accepted) {
        assert.equal(store.current!.turns[0].items[1].status, 'submitted')
      } else {
        assert.equal(store.current!.turns[0].items.length, 1)

        assert.equal(store.error, '引导被拒绝')
      }
    },
  )
}

test('电脑队列手动引导共用立即回显，包含附件且迟到确认不重复消息', async (context) => {
  const store = activeStore()
  const attachment = {
    id: 'file',
    name: 'a.png',
    size: 1,
    mime: 'image/png',
    kind: 'image' as const,
    sourceId: 'original-upload',
  }
  const entry = {
    id: 'remote',
    threadId: 'thread',
    projectId: 'project',
    text: '追加要求',
    attachments: [attachment],
    status: 'pending' as const,
    error: '',
  }

  store.promptQueue = {
    threadId: 'thread',
    revision: 0,
    entries: [entry],
    acceptedIds: ['remote'],
  }
  let finish!: (value: unknown) => void
  const request = context.mock.method(transport, 'request', (action) => {
    assert.equal(action, 'promptQueue.steer')

    return new Promise((resolve) => {
      finish = resolve
    })
  })
  const pending = store.steerQueued('remote', 'turn')

  assert.equal(store.current!.turns[0].items.at(-1)?.status, 'sending')

  assert.deepEqual(store.current!.turns[0].items.at(-1)?.attachments, [
    attachment,
  ])

  assert.equal(await store.steerQueued('remote', 'turn'), false)

  assert.equal(request.mock.callCount(), 1)

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.item',
    payload: {
      threadId: 'thread',
      turnId: 'turn',
      item: {
        id: 'real',
        type: 'userMessage',
        text: '追加要求',
        attachments: [{ ...attachment, id: 'file-after-provider-switch' }],
      },
    },
  })

  finish({
    threadId: 'thread',
    revision: 1,
    entries: [],
    acceptedIds: ['remote'],
  })

  assert.equal(await pending, true)

  assert.equal(store.current!.turns[0].items.length, 2)

  assert.equal(store.current!.turns[0].items.at(-1)?.id, 'real')

  assert.equal(store.promptQueue!.entries.length, 0)

  assert.equal(await store.steerQueued('remote', 'turn'), false)

  assert.equal(request.mock.callCount(), 1)
})

test('真实引导项先于提交确认到达不会重复回显，提交失败不会生成消息', async () => {
  const store = activeStore()
  const request = mock.method(transport, 'request', async () => {
    guideEvent(store, 'early')

    return { turnId: 'turn' }
  })

  try {
    await store.steer('追加要求', 'turn')

    assert.equal(store.current?.turns[0].items.length, 2)

    request.mock.mockImplementation(async () => {
      throw new Error('任务已结束')
    })

    assert.equal(await store.steer('失败的要求', 'turn'), false)

    assert.equal(store.current?.turns[0].items.length, 2)
  } finally {
    request.mock.restore()
  }
})

test('相同文字不同附件的引导按附件标识替换，确认后不会污染新会话', async () => {
  const store = activeStore()
  const request = mock.method(transport, 'request', async () => ({
    turnId: 'turn',
  }))
  const first = {
    id: 'first',
    name: 'a.png',
    size: 1,
    mime: 'image/png',
    kind: 'image' as const,
  }
  const second = { ...first, id: 'second', name: 'b.png' }

  try {
    await store.steer('查看图片', 'turn', [first])

    await store.steer('查看图片', 'turn', [second])

    for (const [id, file] of [
      ['real-second', second],
      ['real-first', first],
    ] as const) {
      store.applyEvent({
        version: 1,
        type: 'event',
        action: 'turn.item',
        payload: {
          threadId: 'thread',
          turnId: 'turn',
          item: {
            id,
            type: 'userMessage',
            text: '查看图片',
            attachments: [file],
          },
        },
      })
    }

    assert.deepEqual(
      store.current?.turns[0].items.map((item) => item.id),
      ['initial', 'real-first', 'real-second'],
    )

    request.mock.mockImplementation(async () => {
      store.reset()

      return { turnId: 'turn' }
    })

    assert.equal(await store.steer('已提交到旧会话', 'turn'), true)

    assert.equal(store.current, null)
  } finally {
    request.mock.restore()
  }
})

for (const timing of [
  '确认后事件',
  '确认前事件',
  '完成快照',
  '重连快照',
] as const) {
  for (const text of ['查看这张图片', '']) {
    test(`统一会话图文仅发送一次：${timing}、${text ? '带文字' : '仅附件'}按上传来源替换回显`, async (context) => {
      setActivePinia(createPinia())
      const store = useThreadStore()
      const upload = {
        id: 'original-upload',
        name: 'image.png',
        size: 38937,
        mime: 'image/png',
        kind: 'image' as const,
      }
      const echoed = { ...upload, id: 'resource-image', sourceId: upload.id }
      const turn = {
        id: 'binding_turn',
        status: 'completed',
        items: [
          {
            id: 'binding_user',
            type: 'userMessage',
            text,
            attachments: [echoed],
          },
        ],
      }

      store.current = {
        id: 'thread',
        projectId: 'project',
        name: '新会话',
        updatedAt: 0,
        turns: [],
        execution: { provider: 'codex' },
      }
      const request = context.mock.method(
        transport,
        'request',
        async (action) => {
          assert.equal(action, 'turn.start')

          if (timing === '确认前事件') {
            store.applyEvent({
              version: 1,
              type: 'event',
              action: 'turn.item',
              payload: {
                threadId: 'thread',
                turnId: turn.id,
                item: turn.items[0],
              },
            })
          }

          return { id: turn.id, status: 'inProgress', items: [] }
        },
      )

      assert.equal(await store.send(text, undefined, undefined, [upload]), true)

      assert.equal(request.mock.callCount(), 1)

      assert.equal(store.current.turns[0].items.length, 1)

      if (timing === '重连快照') {
        request.mock.mockImplementation(async () => ({
          thread: { ...store.current!, turns: [structuredClone(turn)] },
          activeTurnId: '',
          approvals: [],
        }))

        assert.equal(await store.refresh(), true)
      } else {
        for (let replay = 0; replay < 2; replay++) {
          store.applyEvent({
            version: 1,
            type: 'event',
            action: timing === '完成快照' ? 'turn.completed' : 'turn.item',
            payload:
              timing === '完成快照'
                ? { threadId: 'thread', turn }
                : { threadId: 'thread', turnId: turn.id, item: turn.items[0] },
          })
        }
      }

      assert.equal(store.current.turns.length, 1)

      assert.deepEqual(
        store.current.turns[0].items.map((item) => item.id),
        ['binding_user'],
      )

      assert.equal(
        store.current.turns[0].items[0].attachments?.[0].id,
        echoed.id,
      )

      assert.equal(store.current.turns[0].items[0].text, text)
    })
  }
}

test('相同文件名及大小的不同上传按来源分别确认，不误删真正重复发送的引导', async (context) => {
  const store = activeStore()
  const first = {
    id: 'upload-first',
    name: 'image.png',
    size: 10,
    mime: 'image/png',
    kind: 'image' as const,
  }
  const second = { ...first, id: 'upload-second' }

  context.mock.method(transport, 'request', async () => ({ turnId: 'turn' }))

  await store.steer('查看图片', 'turn', [first])

  await store.steer('查看图片', 'turn', [second])

  await store.steer('查看图片', 'turn', [first])

  for (const [id, attachment] of [
    ['second-user', second],
    ['first-user', first],
    ['third-user', first],
  ] as const) {
    store.applyEvent({
      version: 1,
      type: 'event',
      action: 'turn.item',
      payload: {
        threadId: 'thread',
        turnId: 'turn',
        item: {
          id,
          type: 'userMessage',
          text: '查看图片',
          attachments: [
            {
              ...attachment,
              id: 'resource-' + attachment.id,
              sourceId: attachment.id,
            },
          ],
        },
      },
    })
  }

  assert.deepEqual(
    store.current!.turns[0].items.map((item) => item.id),
    ['initial', 'first-user', 'second-user', 'third-user'],
  )
})

test('完成事件只带助手项时保留用户输入，并用最终内容替换流式增量', () => {
  setActivePinia(createPinia())

  const store = useThreadStore()

  store.current = {
    id: 'thread',
    projectId: 'project',
    name: '测试',
    updatedAt: 0,
    turns: [
      {
        id: 'turn',
        status: 'inProgress',
        items: [
          { id: 'user_turn', type: 'userMessage', text: '用户任务' },
          { id: 'agent', type: 'agentMessage', text: '手机连接' },
        ],
      },
    ],
  }

  store.activeTurnId = 'turn'

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.completed',
    payload: {
      threadId: 'thread',
      turn: {
        id: 'turn',
        status: 'completed',
        items: [{ id: 'agent', type: 'agentMessage', text: '手机连接成功' }],
      },
    },
  })

  assert.deepEqual(
    store.current.turns[0].items.map((item) => item.text),
    ['用户任务', '手机连接成功'],
  )

  assert.equal(store.busy, false)

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.item',
    payload: {
      threadId: 'thread',
      turnId: 'turn',
      item: { id: 'real-user', type: 'userMessage', text: '用户任务' },
    },
  })

  assert.equal(
    store.current.turns[0].items.filter((item) => item.type === 'userMessage')
      .length,
    1,
  )
})

test('其他会话的事件不会污染当前流式内容', () => {
  setActivePinia(createPinia())

  const store = useThreadStore()

  store.current = {
    id: 'current',
    projectId: 'project',
    name: '当前',
    updatedAt: 0,
    turns: [],
  }

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.delta',
    payload: {
      threadId: 'other',
      turnId: 'turn',
      itemId: 'item',
      delta: '其他会话',
    },
  })

  assert.equal(store.current.turns.length, 0)
})

test('单桶额度推送保留其他桶，缺失额度不生成虚假百分比', () => {
  setActivePinia(createPinia())

  const store = useUsageStore()
  const window = {
    usedPercent: 20,
    windowDurationMins: 300,
    resetsAt: 1800000000,
  }

  store.update({
    fetchedAt: 1,
    buckets: [
      { id: 'codex', name: 'codex', primary: window, secondary: null },
      { id: 'reserve', name: 'reserve', primary: null, secondary: null },
    ],
  })

  store.update({
    fetchedAt: 2,
    buckets: [
      {
        id: 'codex',
        name: 'codex',
        primary: { ...window, usedPercent: 35 },
        secondary: null,
      },
    ],
  })

  assert.equal(store.snapshot.buckets.length, 2)

  assert.equal(store.snapshot.buckets[0].primary?.usedPercent, 35)

  assert.equal(store.snapshot.buckets[1].primary, null)
})

test('长会话连续增量保持响应式更新，完成后继续更新不写入过期缓存', async () => {
  setActivePinia(createPinia())

  const store = useThreadStore()

  store.current = {
    id: 'long',
    projectId: 'project',
    name: '长会话',
    updatedAt: 0,
    turns: Array.from({ length: 2000 }, (_, index) => ({
      id: 'history-' + index,
      status: 'completed',
      items: [],
    })),
  }
  let observed = ''
  const stop = watch(
    () => store.current?.turns.at(-1)?.items[0]?.text,
    (text) => {
      observed = text || ''
    },
  )
  const started = performance.now()

  for (let index = 0; index < 20000; index++) {
    store.applyEvent({
      version: 1,
      type: 'event',
      action: 'turn.delta',
      payload: {
        threadId: 'long',
        turnId: 'live',
        itemId: 'agent',
        delta: '字',
      },
    })
  }

  await nextTick()

  assert.equal(observed.length, 20000)

  assert.equal(store.current.turns.length, 80)

  assert.equal(store.current.turns[0].id, 'history-1921')

  console.log(
    '2000 条历史任务 + 20000 次增量处理耗时：' +
      Math.round(performance.now() - started) +
      'ms',
  )

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.completed',
    payload: {
      threadId: 'long',
      turn: {
        id: 'live',
        status: 'completed',
        items: [{ id: 'agent', type: 'agentMessage', text: '完成' }],
      },
    },
  })

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.delta',
    payload: {
      threadId: 'long',
      turnId: 'live',
      itemId: 'agent',
      delta: '结果',
    },
  })

  await nextTick()

  assert.equal(observed, '完成结果')

  stop()
})

test('同一任务中的引导消息保留原始要求，并按真实 item 标识去重', () => {
  setActivePinia(createPinia())
  const store = useThreadStore()

  store.current = {
    id: 'thread',
    projectId: 'project',
    name: '测试',
    updatedAt: 0,
    turns: [
      {
        id: 'turn',
        status: 'inProgress',
        items: [{ id: 'user_turn', type: 'userMessage', text: '原始要求' }],
      },
    ],
  }

  store.activeTurnId = 'turn'
  const event = {
    version: 1 as const,
    type: 'event' as const,
    action: 'turn.item',
    payload: {
      threadId: 'thread',
      turnId: 'turn',
      item: { id: 'steered', type: 'userMessage', text: '追加要求' },
    },
  }

  store.applyEvent(event)

  store.applyEvent(event)

  assert.deepEqual(
    store.current.turns[0].items.map((item) => item.text),
    ['原始要求', '追加要求'],
  )

  assert.equal(store.activeTurnId, 'turn')

  store.applyEvent({
    ...event,
    payload: {
      ...event.payload,
      item: { id: 'real-initial', type: 'userMessage', text: '原始要求' },
    },
  })

  assert.equal(store.current.turns[0].items.length, 2)

  assert.deepEqual(
    store.current.turns[0].items.map((item) => item.text),
    ['原始要求', '追加要求'],
  )
})
