import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { useProjectStore, type ProjectGroup } from '../src/store/project'
import { usePreferencesStore } from '../src/store/preferences'
import { useThreadStore } from '../src/store/thread'
import { usePersistenceStore } from '../src/store/persistence'
import { STORE_STORAGE_KEYS } from '../src/store/storage'
import { transport } from '../src/services/transport'
import {
  readProjectListCache,
  projectListIdentity,
  writeProjectListCache,
} from '../src/services/projectListCache'

/** 创建原生 APP 本机存储并在每次启动时建立独立 Store。
 * @param context 当前测试生命周期。
 * @param platform 模拟的客户端平台。
 */
function fixture(context: TestContext, platform = 'app') {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const original = Object.getOwnPropertyDescriptor(globalThis, 'uni')
  const disk = new Map<string, string>()
  const stores: ReturnType<typeof useProjectStore>[] = []
  let failWrite = false

  Object.defineProperty(globalThis, 'uni', {
    configurable: true,
    value: {
      getSystemInfoSync: () => ({ uniPlatform: platform }),
      getStorageSync: (key: string) => disk.get(key) || '',
      setStorageSync: (key: string, text: string) => {
        if (failWrite) {
          throw new Error('存储空间不足')
        }

        disk.set(key, text)
      },
    },
  })

  context.after(() => {
    for (const store of stores) {
      store.$dispose()
    }

    if (original) {
      Object.defineProperty(globalThis, 'uni', original)
    } else {
      Reflect.deleteProperty(globalThis, 'uni')
    }
  })

  return {
    disk,
    failWrites: () => {
      failWrite = true
    },
    /** 模拟退出进程后再次打开 APP。 */
    start() {
      setActivePinia(createPinia())
      const preferences = usePreferencesStore()

      preferences.$patch({ agentUrl: 'ws://pc', agentToken: 'private-token' })
      const projects = useProjectStore()

      stores.push(projects)

      return { projects, preferences, threads: useThreadStore() }
    },
  }
}

/** 提供包含正文和运行状态的列表样本，验证缓存只保存元数据。 */
function groups(): ProjectGroup[] {
  return ['first', 'removed'].map((id) => ({
    id,
    name: id,
    path: 'D:/' + id,
    collapsed: false,
    loaded: true,
    loading: false,
    error: '',
    nextCursor: null,
    threads: [
      {
        id: id + '-thread',
        projectId: id,
        name: '原会话',
        updatedAt: 10,
        running: true,
        executionError: '不缓存运行错误',
        turns: [
          {
            id: 'turn',
            status: 'completed',
            items: [
              {
                id: 'message',
                type: 'agentMessage',
                text: 'private-chat-body',
              },
            ],
          },
        ],
      },
    ],
  }))
}

test('APP 启动时收起旧缓存中已展开的聊天，保留其会话和其他项目的显示状态', (context) => {
  const f = fixture(context)
  const first = f.start()
  const [project, chat] = groups()

  chat.id = 'general-chat'

  chat.name = '聊天'

  chat.threads[0].projectId = chat.id

  f.disk.set(
    STORE_STORAGE_KEYS.projectLists,
    JSON.stringify({
      version: 1,
      entries: [
        {
          identity: projectListIdentity(
            first.preferences.agentUrl,
            first.preferences.agentToken,
            first.preferences.cliProvider,
          ),
          currentProjectId: chat.id,
          groups: [project, chat],
        },
      ],
    }),
  )

  const { projects } = f.start()

  assert.equal(projects.currentProjectId, chat.id)

  assert.deepEqual(
    projects.groups.map((group) => group.collapsed),
    [false, true],
  )

  assert.equal(projects.groups[1].threads[0].id, chat.threads[0].id)
})

test('APP 再次启动立即恢复列表，后台刷新不显示 loading，代理结果同步改名、排序和移除', async (context) => {
  const f = fixture(context)
  const first = f.start()

  assert.equal(first.projects.cached, false)

  first.projects.groups = groups()

  first.projects.cached = true

  first.projects.currentProjectId = 'first'

  context.mock.timers.tick(200)

  first.projects.$dispose()
  const raw = f.disk.get(STORE_STORAGE_KEYS.projectLists)!

  assert.equal(raw.includes('private-token'), false)

  assert.equal(raw.includes('private-chat-body'), false)

  assert.equal(raw.includes('不缓存运行错误'), false)
  const second = f.start()

  assert.equal(second.projects.cached, true)

  assert.equal(second.projects.groups.length, 2)

  assert.equal(second.projects.groups[0].threads[0].running, false)

  assert.deepEqual(second.projects.groups[0].threads[0].turns, [])
  let finish!: (value: unknown) => void

  context.mock.method(transport, 'request', async (action, payload) => {
    if (action === 'project.list') {
      return [
        { id: 'added', name: '电脑新增置顶项目' },
        { id: 'first', name: '电脑重命名项目' },
      ]
    }

    if ((payload as { projectId: string }).projectId === 'added') {
      return { threads: [], nextCursor: null }
    }

    return new Promise((resolve) => {
      finish = resolve
    })
  })
  const refresh = second.projects.refresh(false)

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(second.projects.groups[1].name, '电脑重命名项目')

  assert.deepEqual(
    second.projects.groups.map((group) => group.id),
    ['added', 'first'],
  )

  assert.equal(second.projects.groups[1].loading, false)

  assert.equal(second.projects.groups[1].threads[0].name, '原会话')

  finish({
    threads: [
      {
        id: 'new',
        projectId: 'first',
        name: '电脑新会话',
        updatedAt: 20,
        turns: [],
      },
    ],
    nextCursor: null,
  })

  await refresh

  context.mock.timers.tick(200)

  second.projects.$dispose()
  const third = f.start()

  assert.equal(third.projects.groups[1].threads[0].name, '电脑新会话')

  third.projects.remove('new')

  third.projects.applyMetadata([{ id: 'first', name: '手机改名同步' }])

  context.mock.timers.tick(200)

  third.projects.$dispose()
  const fourth = f.start()

  assert.equal(fourth.projects.groups[0].threads.length, 0)

  assert.equal(fourth.projects.groups[0].name, '手机改名同步')
})

test('首次加载保留 loading；切换电脑、口令或独立 CLI 后丢弃迟到响应且不混用缓存', async (context) => {
  const f = fixture(context)
  const { projects, preferences } = f.start()
  let finish!: (value: unknown) => void

  context.mock.method(transport, 'request', async (action) => {
    if (action === 'project.list') {
      return [{ id: 'first', name: '首次项目' }]
    }

    return new Promise((resolve) => {
      finish = resolve
    })
  })
  const request = projects.refresh(false)

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(projects.groups[0].loading, true)

  preferences.agentUrl = 'ws://other'

  assert.deepEqual(projects.groups, [])

  assert.equal(projects.cached, false)

  finish({ threads: groups()[0].threads, nextCursor: null })

  await request

  assert.deepEqual(projects.groups, [])

  preferences.agentUrl = 'ws://pc'

  assert.equal(projects.groups[0].name, '首次项目')

  preferences.agentToken = 'other-token'

  assert.deepEqual(projects.groups, [])

  preferences.agentToken = 'private-token'

  preferences.cliProvider = 'grok'

  assert.deepEqual(projects.groups, [])
})

test('缓存列表可直接向代理读取会话正文，无需等待列表刷新；已归档或不存在保留原内容并反馈错误', async (context) => {
  const f = fixture(context)
  const identity = projectListIdentity('ws://pc', 'private-token', 'codex')

  writeProjectListCache(identity, {
    groups: groups(),
    currentProjectId: 'first',
  })
  const { projects, threads } = f.start()
  let finish!: (value: unknown) => void
  let failure = ''
  const calls: string[] = []

  context.mock.method(transport, 'request', async (action) => {
    calls.push(action)

    if (action === 'project.list') {
      return new Promise((resolve) => {
        finish = resolve
      })
    }

    assert.equal(action, 'thread.resume')

    if (failure) {
      throw new Error(failure)
    }

    return {
      thread: {
        ...groups()[0].threads[0],
        name: '代理最新正文',
        running: false,
      },
      activeTurnId: '',
      approvals: [],
      questions: [],
    }
  })
  const refresh = projects.refresh(false)

  assert.equal(await threads.open('first', 'first-thread'), true)

  assert.equal(threads.current?.name, '代理最新正文')

  assert.deepEqual(calls, ['project.list', 'thread.resume'])

  for (const error of [
    '会话归档状态已变化，请刷新列表',
    '会话不存在或不属于当前项目',
  ]) {
    failure = error

    assert.equal(await threads.open('first', 'missing'), false)

    assert.equal(threads.error, error)

    assert.equal(threads.current?.id, 'first-thread')
  }

  finish([])

  await refresh

  assert.deepEqual(projects.groups, [])
})

test('缓存损坏或存储失败不阻止代理刷新，网络失败保留旧列表并可重试', async (context) => {
  const f = fixture(context)

  f.disk.set(STORE_STORAGE_KEYS.projectLists, '{broken')
  const { projects } = f.start()

  assert.equal(projects.cached, false)

  assert.ok(usePersistenceStore().errors.projectLists)
  let fail = false

  context.mock.method(transport, 'request', async (action) => {
    if (fail) {
      throw new Error('电脑暂时离线')
    }

    return action === 'project.list'
      ? [{ id: 'first', name: '项目' }]
      : { threads: groups()[0].threads, nextCursor: null }
  })

  await projects.refresh(false)

  context.mock.timers.tick(200)

  assert.equal(usePersistenceStore().errors.projectLists, undefined)

  fail = true

  await projects.refresh(false)

  assert.equal(projects.groups.length, 1)

  assert.equal(projects.error, '电脑暂时离线')

  f.failWrites()

  projects.groups[0].name = '更新缓存'

  context.mock.timers.tick(200)

  assert.ok(usePersistenceStore().errors.projectLists)

  assert.ok(
    readProjectListCache(
      projectListIdentity('ws://pc', 'private-token', 'codex'),
    ),
  )
})

test('H5 不恢复或写入 APP 列表缓存', (context) => {
  const f = fixture(context, 'web')
  const { projects } = f.start()

  projects.groups = groups()

  context.mock.timers.tick(200)

  assert.equal(projects.cached, false)

  assert.equal(f.disk.has(STORE_STORAGE_KEYS.projectLists), false)
})
