import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { useProjectStore } from '../src/store/project'
import { transport } from '../src/services/transport'
import { usePreferencesStore } from '../src/store/preferences'
import { useThreadStore } from '../src/store/thread'
import type { RemoteConversation } from '../src/types/protocol'
import { assistantWorkProject } from '../../../packages/feature-catalog/src/workspace'

test('小R派发后，新会话立即显示在所属项目的第一条，重复状态不会改变顺序', () => {
  setActivePinia(createPinia())
  const projects = useProjectStore()
  const previous = {
    id: 'previous',
    projectId: 'project',
    name: '已有会话',
    updatedAt: 100,
    turns: [],
  }
  const thread = { ...previous, id: 'new', name: '小R派发的会话' }

  projects.add({ id: 'project', name: '普通项目' })

  projects.groups[0].collapsed = false

  projects.groups[0].loaded = true

  projects.upsert(previous)

  const status = {
    threadId: thread.id,
    projectId: thread.projectId,
    turnId: 'task-turn',
    running: true,
    newMessage: true,
    thread,
  }

  projects.applyStatus(status, '')

  assert.deepEqual(
    projects.groups[0].threads.map(({ id }) => id),
    [thread.id, previous.id],
  )

  assert.equal(projects.groups[0].threads[0].running, true)

  projects.upsert(previous, true)

  projects.applyStatus(status, '')

  assert.equal(projects.groups[0].threads[0].id, previous.id)
})

test('小R任务创建和状态刷新时保留工作目录的展开状态', async (context) => {
  setActivePinia(createPinia())
  const projects = useProjectStore()
  const task: RemoteConversation = {
    id: 'assistant-task',
    projectId: assistantWorkProject.id,
    name: '无项目任务',
    updatedAt: 1,
    turns: [],
  }
  let threadReads = 0
  let hasTask = false

  context.mock.method(transport, 'request', async (action, payload) => {
    if (action === 'project.list') {
      return [
        { id: 'project', name: '普通项目' },
        ...(hasTask
          ? [{ ...assistantWorkProject, runningThreadIds: [task.id] }]
          : []),
      ]
    }

    assert.equal(action, 'thread.list')

    assert.equal((payload as { projectId: string }).projectId, task.projectId)

    threadReads++

    return { threads: [task], nextCursor: null }
  })

  await projects.refresh()

  hasTask = true

  projects.applyStatus(
    {
      threadId: task.id,
      projectId: task.projectId,
      running: true,
      thread: task,
    },
    '',
  )

  const group = projects.assistantWorkspaceGroup!

  assert.equal(group.collapsed, true)

  assert.deepEqual(group.runningThreadIds, [task.id])

  assert.equal(group.threads[0].running, true)

  await projects.refresh()

  assert.equal(group.collapsed, true)

  assert.equal(threadReads, 0)

  assert.deepEqual(
    projects.projectGroups.map(({ id }) => id),
    ['project'],
  )

  await projects.toggle(assistantWorkProject.id)

  assert.equal(group.collapsed, false)

  assert.deepEqual(group.threads, [{ ...task, running: true, unread: false }])

  assert.equal(threadReads, 1)

  projects.setRunning(task.id, false, task.projectId)

  assert.deepEqual(group.runningThreadIds, [])

  assert.equal(group.threads[0].running, false)

  await projects.refresh()

  assert.equal(group.collapsed, false)

  assert.deepEqual(group.runningThreadIds, [])
})

test('会话列表保留并更新桌面可用标记，缺失字段的旧快照不清除已知来源', async (context) => {
  setActivePinia(createPinia())
  const projects = useProjectStore()
  const thread: RemoteConversation = {
    id: 'thread',
    projectId: 'project',
    name: '会话',
    updatedAt: 0,
    turns: [],
    desktopAvailable: true,
  }

  context.mock.method(transport, 'request', async (action) => {
    if (action === 'project.list') {
      return [{ id: 'project', name: '项目' }]
    }

    return { threads: [structuredClone(thread)], nextCursor: null }
  })

  await projects.refresh()

  assert.deepEqual(projects.groups[0].threads, [])

  await projects.load('project')

  assert.equal(projects.groups[0].threads[0].desktopAvailable, true)

  projects.upsert({ ...thread, desktopAvailable: false })

  assert.equal(projects.groups[0].threads[0].desktopAvailable, false)

  projects.upsert(thread)

  projects.upsert({ ...thread, desktopAvailable: undefined })

  assert.equal(projects.groups[0].threads[0].desktopAvailable, true)

  thread.desktopAvailable = false

  await projects.load('project')

  assert.equal(projects.groups[0].threads[0].desktopAvailable, false)
})

test('聊天首次加载和新增时默认收起，手动展开后刷新保持选择', async (context) => {
  for (const initial of ['refresh', 'add']) {
    setActivePinia(createPinia())
    const store = useProjectStore()
    const activeChat: RemoteConversation = {
      id: 'active-chat',
      projectId: 'general-chat',
      name: '进行中的聊天',
      updatedAt: 0,
      turns: [],
      running: true,
    }

    context.mock.method(transport, 'request', async (action, payload) => {
      if (action === 'project.list') {
        return [
          { id: 'general-chat', name: '聊天' },
          { id: 'project', name: '项目' },
        ]
      }

      return {
        threads:
          (payload as { projectId: string }).projectId === 'general-chat'
            ? [{ ...activeChat }]
            : [],
        nextCursor: null,
      }
    })

    if (initial === 'add') {
      store.add({ id: 'general-chat', name: '聊天' })

      assert.equal(store.groups[0].collapsed, true)

      await new Promise<void>((resolve) => setImmediate(resolve))
    }

    await store.refresh()
    const chat = store.groups.find((group) => group.id === 'general-chat')!

    assert.equal(chat.collapsed, true)

    assert.equal(chat.threads.length, 0)

    assert.equal(
      store.groups.find((group) => group.id === 'project')?.collapsed,
      true,
    )

    await store.toggle('general-chat')

    assert.equal(chat.collapsed, false)

    assert.equal(chat.threads[0].running, true)

    store.toggle('general-chat')

    store.reset()

    await store.refresh()
    const reopenedChat = store.groups.find(
      (group) => group.id === 'general-chat',
    )!

    assert.equal(reopenedChat.collapsed, true)

    assert.equal(reopenedChat.threads.length, 0)
  }
})

test('已展开分组收起再展开使用缓存，显式刷新才重新读取', async (context) => {
  setActivePinia(createPinia())
  const store = useProjectStore()
  let reads = 0

  context.mock.method(transport, 'request', async (action) => {
    if (action === 'project.list') {
      return [{ id: 'project', name: '项目' }]
    }

    reads++

    return {
      threads: [
        {
          id: 'one',
          projectId: 'project',
          name: '第一条',
          updatedAt: 1,
          turns: [],
        },
      ],
      nextCursor: null,
    }
  })

  await store.refresh()

  assert.equal(reads, 0)

  await store.toggle('project')

  assert.equal(reads, 1)

  await store.toggle('project')

  await store.toggle('project')

  assert.equal(reads, 1)

  await store.refresh(false)

  assert.equal(reads, 2)
})

test('聊天分页按需读取并去重，失败保留已加载页且能重试同一游标', async (context) => {
  setActivePinia(createPinia())
  const store = useProjectStore()
  const cursors: unknown[] = []
  let fail!: (cause: Error) => void
  let failPage = true

  context.mock.method(transport, 'request', async (action, payload) => {
    if (action === 'project.list') {
      return [{ id: 'general-chat', name: '聊天' }]
    }
    const cursor = (payload as { cursor?: string }).cursor

    cursors.push(cursor)

    if (cursor && failPage) {
      return new Promise((_resolve, reject) => {
        fail = reject
      })
    }

    return {
      threads: [
        {
          id: cursor ? 'second' : 'first',
          projectId: 'general-chat',
          name: '聊天',
          updatedAt: cursor ? 0 : 1,
          turns: [],
        },
      ],
      nextCursor: cursor ? null : 'page-two',
    }
  })

  await store.refresh()

  assert.deepEqual(cursors, [], '收起时不读取聊天历史')

  const expanding = store.toggle('general-chat')

  await store.load('general-chat')

  assert.deepEqual(cursors, [undefined, 'page-two'])

  fail(new Error('分页读取失败'))

  await expanding

  assert.deepEqual(
    store.groups[0].threads.map((thread) => thread.id),
    ['first'],
  )

  assert.equal(store.groups[0].nextCursor, 'page-two')

  assert.equal(store.groups[0].loading, false)

  assert.equal(store.groups[0].error, '分页读取失败')

  failPage = false

  await store.load('general-chat', true)

  assert.deepEqual(cursors, [undefined, 'page-two', 'page-two'])

  assert.deepEqual(
    store.groups[0].threads.map((thread) => thread.id),
    ['first', 'second'],
  )

  assert.equal(store.groups[0].error, '')

  await store.load('general-chat', true)

  assert.equal(cursors.length, 3, '末页不重复请求')
})

test('进入时仅展开运行项目，忽略旧折叠偏好，后续刷新保留手动选择', async (context) => {
  setActivePinia(createPinia())
  const preferences = usePreferencesStore()

  preferences.agentUrl = 'ws://computer'

  preferences.setCollapsedProjects(['running'])
  const store = useProjectStore()
  let running = true

  context.mock.method(transport, 'request', async (action, payload) => {
    if (action === 'project.list') {
      return ['running', 'idle'].map((id) => ({
        id,
        name: id,
        runningThreadIds: running && id === 'running' ? ['running-thread'] : [],
      }))
    }

    const projectId = (payload as { projectId: string }).projectId

    return {
      threads: [
        {
          id: projectId + '-thread',
          projectId,
          name: projectId,
          updatedAt: 0,
          turns: [],
          running: projectId === 'running' && running,
        },
      ],
      nextCursor: null,
    }
  })

  await store.refresh()

  assert.deepEqual(
    store.groups.map((group) => group.collapsed),
    [false, true],
  )

  store.toggle('running')

  store.toggle('idle')

  store.setRunning('running-thread', true, 'running')

  await store.refresh()

  assert.deepEqual(
    store.groups.map((group) => group.collapsed),
    [true, false],
  )

  store.upsert(store.groups[1].threads[0])

  assert.equal(store.groups[0].collapsed, true)

  running = false

  store.reset()

  await store.refresh()

  assert.ok(store.groups.every((group) => group.collapsed))

  assert.equal(store.groups[0].threads.length, 0)

  store.setRunning('running-thread', true, 'running')

  assert.equal(store.groups[0].collapsed, false)
})

test('初次加载期间手动展开和预先收到的运行状态不会被列表覆盖', async (context) => {
  setActivePinia(createPinia())
  const store = useProjectStore()
  let runningProject = false
  let finish!: (value: unknown) => void

  context.mock.method(transport, 'request', async (action) => {
    if (action === 'project.list') {
      return [
        {
          id: 'project',
          name: '项目',
          runningThreadIds: runningProject ? ['active'] : [],
        },
      ]
    }

    return new Promise((resolve) => {
      finish = resolve
    })
  })
  const pending = store.refresh()

  await Promise.resolve()

  assert.equal(store.groups[0].collapsed, true)

  store.toggle('project')

  finish({ threads: [], nextCursor: null })

  await pending

  assert.equal(store.groups[0].collapsed, false)

  store.reset()

  runningProject = true
  const next = store.refresh()

  await Promise.resolve()

  finish({
    threads: [
      {
        id: 'active',
        projectId: 'project',
        name: '运行',
        turns: [],
        updatedAt: 0,
        running: false,
      },
    ],
    nextCursor: null,
  })

  await next

  assert.equal(store.groups[0].collapsed, false)
})

test('添加项目时收到并发刷新，不丢失正在加载的分组及其响应', async (context) => {
  setActivePinia(createPinia())
  const original = transport.request
  let finish: (value: unknown) => void = () => {}
  const pending = new Promise((resolve) => {
    finish = resolve
  })

  context.after(() => {
    transport.request = original
  })

  transport.request = async <T>(action: string): Promise<T> => {
    if (action === 'project.list') {
      return [{ id: 'new', name: '桌面项目名称', path: 'D:/Project/new' }] as T
    }

    return pending as Promise<T>
  }
  const store = useProjectStore()

  store.add({ id: 'new', name: '手机添加', path: 'D:/Project/new' })
  const group = store.groups[0]

  assert.equal(group.loading, false)

  await store.refresh()

  assert.equal(store.groups[0], group)

  assert.equal(group.name, '桌面项目名称')

  const loading = store.toggle('new')

  assert.equal(group.loading, true)

  finish({
    threads: [
      {
        id: 'history',
        projectId: 'new',
        name: '历史会话',
        updatedAt: 1,
        turns: [],
      },
    ],
    nextCursor: null,
  })

  await loading

  assert.equal(group.loading, false)

  assert.equal(group.loaded, true)

  assert.equal(group.threads[0].name, '历史会话')
})

test('完成状态优先于迟到的历史快照，后台完成亮蓝点且阅读后重复事件不会再点亮', async (context) => {
  setActivePinia(createPinia())
  const preferences = usePreferencesStore()

  preferences.agentUrl = 'ws://computer'
  const store = useProjectStore()
  const thread = {
    id: 'thread',
    projectId: 'project',
    name: '会话',
    updatedAt: 1,
    turns: [],
    running: true,
  }

  store.groups = [
    {
      id: 'project',
      name: '项目',
      path: 'D:/Project',
      threads: [thread],
      nextCursor: null,
      loading: false,
      loaded: true,
      collapsed: false,
      error: '',
    },
  ]

  context.mock.method(transport, 'request', async () => {
    store.applyStatus(
      {
        threadId: 'thread',
        turnId: 'turn',
        status: 'completed',
        running: false,
      },
      'other',
    )

    return { threads: [{ ...thread, running: true }], nextCursor: null }
  })

  await store.load('project')

  assert.equal(store.groups[0].threads[0].running, false)

  assert.equal(store.groups[0].threads[0].unread, true)

  assert.deepEqual(preferences.completedThreads['ws://computer'], ['thread'])

  store.markRead('thread')

  store.applyStatus(
    { threadId: 'thread', turnId: 'turn', status: 'completed', running: false },
    'other',
  )

  store.applyStatus(
    { threadId: 'thread', turnId: 'turn', status: 'inProgress', running: true },
    'other',
  )

  assert.equal(store.groups[0].threads[0].unread, false)

  assert.equal(store.groups[0].threads[0].running, false)

  assert.deepEqual(preferences.completedThreads['ws://computer'], [])

  store.applyStatus(
    { threadId: 'thread', turnId: 'next', status: 'inProgress', running: true },
    'thread',
  )

  assert.equal(store.groups[0].threads[0].running, true)

  store.applyStatus(
    { threadId: 'thread', turnId: 'turn', status: 'completed', running: false },
    'other',
  )

  assert.equal(store.groups[0].threads[0].running, true)

  store.applyStatus(
    { threadId: 'thread', turnId: 'next', status: 'completed', running: false },
    'thread',
  )

  assert.equal(store.groups[0].threads[0].unread, false)
})

test('失败和中断停止转圈但不生成完成蓝点，代理退出也清除历史快照中的运行状态', () => {
  setActivePinia(createPinia())
  const store = useProjectStore()

  store.groups = [
    {
      id: 'project',
      name: '项目',
      path: 'D:/Project',
      threads: [
        {
          id: 'thread',
          projectId: 'project',
          name: '会话',
          updatedAt: 1,
          turns: [],
          running: true,
        },
      ],
      nextCursor: null,
      loading: false,
      loaded: true,
      collapsed: false,
      error: '',
    },
  ]

  store.clearRunning()

  assert.equal(store.groups[0].threads[0].running, false)

  for (const status of ['failed', 'interrupted']) {
    store.applyStatus(
      { threadId: 'thread', turnId: status, running: true },
      'other',
    )

    store.applyStatus(
      { threadId: 'thread', turnId: status, status, running: false },
      'other',
    )

    store.applyStatus(
      { threadId: 'thread', turnId: status, running: true },
      'other',
    )

    assert.equal(store.groups[0].threads[0].running, false)

    assert.notEqual(store.groups[0].threads[0].unread, true)

    assert.equal(store.completedConversations.length, 0)

    assert.equal(
      store.finishedConversations.get('thread')?.status,
      status === 'failed' ? 'failed' : undefined,
    )
  }
})

test('点击打开会话和更新名称不置顶，恢复接口的新时间不改变消息排序，成功提问才置顶', async (context) => {
  setActivePinia(createPinia())
  const projects = useProjectStore()
  const threads = useThreadStore()
  const first: RemoteConversation = {
    id: 'first',
    projectId: 'project',
    name: '会话一',
    updatedAt: 200,
    turns: [],
  }
  const second: RemoteConversation = {
    ...first,
    id: 'second',
    name: '会话二',
    updatedAt: 100,
  }

  projects.groups = [
    {
      id: 'project',
      name: '项目',
      threads: [first, second],
      nextCursor: null,
      loading: false,
      loaded: true,
      collapsed: false,
      error: '',
    },
  ]

  context.mock.method(transport, 'request', async (action: string) => {
    if (action === 'thread.resume') {
      return {
        thread: { ...second, name: '读取后的会话名', updatedAt: 999 },
        activeTurnId: '',
        approvals: [],
      }
    }

    return { id: 'turn', status: 'inProgress', items: [] }
  })

  projects.markRead('second')

  await threads.open('project', 'second')

  assert.equal(threads.current?.id, 'second')

  assert.deepEqual(
    projects.groups[0].threads.map((item) => item.id),
    ['first', 'second'],
  )

  assert.equal(projects.groups[0].threads[1].name, '读取后的会话名')

  assert.equal(projects.groups[0].threads[1].updatedAt, 100)

  projects.upsert({ ...second, name: '新名称', updatedAt: 1000 })

  assert.equal(projects.groups[0].threads[0].id, 'first')

  projects.upsert({ ...second, id: 'third', updatedAt: 2000 })

  assert.deepEqual(
    projects.groups[0].threads.map((item) => item.id),
    ['first', 'second', 'third'],
  )

  assert.equal(await threads.send('在这个会话里提问'), true)

  assert.equal(projects.groups[0].threads[0].id, 'second')
})

test('普通发送和任务中追加置顶，失败不改变顺序，同秒发送及迟到刷新保留顺序', async (context) => {
  setActivePinia(createPinia())

  context.mock.method(Date, 'now', () => 100000)
  const projects = useProjectStore()
  const threads = useThreadStore()
  const first: RemoteConversation = {
    id: 'first',
    projectId: 'project',
    name: '会话一',
    updatedAt: 2,
    turns: [],
  }
  const second: RemoteConversation = {
    id: 'second',
    projectId: 'project',
    name: '会话二',
    updatedAt: 200,
    turns: [],
  }

  projects.groups = [
    {
      id: 'project',
      name: '项目',
      path: 'D:/Project',
      threads: [second, first],
      nextCursor: null,
      loading: false,
      loaded: true,
      collapsed: false,
      error: '',
    },
  ]
  let fail = false

  context.mock.method(transport, 'request', async (action: string) => {
    if (action === 'thread.list') {
      return {
        threads: [{ ...second }, { ...first, updatedAt: 2 }],
        nextCursor: null,
      }
    }

    if (fail) {
      throw new Error('发送失败')
    }

    return { id: 'turn', status: 'inProgress', items: [] }
  })

  threads.current = { ...first, turns: [] }

  assert.equal(await threads.send('新消息'), true)

  assert.equal(projects.groups[0].threads[0].id, 'first')

  projects.upsert({ ...second, updatedAt: 100 }, true)

  assert.equal(projects.groups[0].threads[0].id, 'second')

  await projects.load('project')

  assert.deepEqual(
    projects.groups[0].threads.map((thread) => thread.id),
    ['second', 'first'],
  )

  assert.equal(await threads.steer('追加消息', 'turn'), true)

  assert.equal(projects.groups[0].threads[0].id, 'first')

  await projects.load('project')

  assert.equal(projects.groups[0].threads[0].id, 'first')

  fail = true

  threads.activeTurnId = ''

  threads.current = { ...second, turns: [] }

  assert.equal(await threads.send('失败的消息'), false)

  assert.equal(projects.groups[0].threads[0].id, 'first')

  projects.upsert({ ...second, updatedAt: 100 })

  assert.equal(projects.groups[0].threads[0].id, 'first')

  projects.reset()

  projects.groups = [
    {
      id: 'project',
      name: '项目',
      path: 'D:/Project',
      threads: [first, second],
      nextCursor: null,
      loading: false,
      loaded: true,
      collapsed: false,
      error: '',
    },
  ]

  await projects.load('project')

  assert.equal(projects.groups[0].threads[0].id, 'second')
})
