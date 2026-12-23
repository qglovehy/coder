import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { h, nextTick } from 'vue'
import { useProjectStore } from '../src/store/project'
import { useThreadStore } from '../src/store/thread'
import { transport } from '../src/services/transport'
import type { RemoteConversation } from '../src/types/protocol'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

/** 创建归档读取测试所需的会话。
 * @param id 归档会话标识。
 */
function archivedThread(id: string): RemoteConversation {
  return {
    id,
    projectId: 'project',
    name: id,
    updatedAt: 0,
    turns: [],
    readOnly: true,
    archived: true,
  }
}

test('归档分页去重，旧代理隐藏入口，切换电脑后迟到列表失效', async (context) => {
  setActivePinia(createPinia())
  const projects = useProjectStore()
  let supported = true
  let resolvePage: ((value: unknown) => void) | undefined

  context.mock.method(transport, 'request', async (action, payload) => {
    if (action === 'device.status') {
      return { capabilities: supported ? ['thread.archiveList'] : [] }
    }

    if (resolvePage) {
      return new Promise((resolve) => {
        resolvePage = resolve
      })
    }

    return (payload as { cursor?: string })?.cursor
      ? {
          threads: [archivedThread('one'), archivedThread('two')],
          nextCursor: null,
        }
      : { threads: [archivedThread('one')], nextCursor: 'next' }
  })

  await projects.loadArchives()

  await projects.loadArchives(true)

  assert.deepEqual(
    projects.archives.threads.map((thread) => thread.id),
    ['one', 'two'],
  )

  assert.equal(projects.archives.nextCursor, null)

  resolvePage = () => {}
  const loading = projects.loadArchives()

  await Promise.resolve()

  projects.reset()

  resolvePage({ threads: [archivedThread('old')], nextCursor: null })

  await loading

  assert.deepEqual(projects.archives.threads, [])

  supported = false

  await projects.loadArchives()

  assert.equal(projects.archives.supported, false)
})

test('归档内容完整只读打开，后续同步继续只读，不进入普通项目列表或触发发送', async (context) => {
  setActivePinia(createPinia())
  const thread = archivedThread('archive')

  thread.turns = Array.from({ length: 65 }, (_, index) => ({
    id: String(index),
    status: 'completed',
    items: [],
  }))
  const actions: string[] = []

  context.mock.method(transport, 'request', async (action) => {
    actions.push(action)

    return {
      thread,
      activeTurnId: '',
      compacting: false,
      approvals: [],
      questions: [],
    }
  })
  const projects = useProjectStore()

  projects.groups = [
    {
      id: 'project',
      name: '项目',
      threads: [],
      nextCursor: null,
      loading: false,
      loaded: true,
      collapsed: false,
      error: '',
    },
  ]
  const threads = useThreadStore()

  await threads.open('project', 'archive', true)

  assert.equal(threads.current?.turns.length, 65)

  assert.equal(threads.current?.turns[0].id, '0')

  assert.equal(threads.current?.readOnly, true)

  assert.deepEqual(projects.groups[0].threads, [])

  assert.equal(await threads.send('不能发送'), false)

  await threads.refresh()

  assert.equal(threads.current?.turns.length, 65)

  assert.deepEqual(actions, ['thread.archiveRead', 'thread.archiveRead'])
})

test('设置归档列表可重试恢复，等待响应期间阻止重复操作，成功后回到原项目', async (context) => {
  const pinia = createPinia()
  const projects = useProjectStore(pinia)
  const thread = archivedThread('旧聊天')
  const project = { id: thread.projectId, name: '原项目', path: 'D:/project' }
  let restore:
    | { resolve: (result: unknown) => void; reject: (error: Error) => void }
    | undefined
  let calls = 0
  let restored = false
  const results = Array.from({ length: 15 }, (_, index) =>
    archivedThread('近期归档 ' + (index + 1)),
  )
  const queries: { page: number; pageSize: number; query: string }[] = []

  context.mock.method(transport, 'request', async (action, payload) => {
    if (action === 'device.status') {
      return { capabilities: ['thread.archivePage', 'thread.unarchive'] }
    }

    if (action === 'thread.archivePage') {
      const request = payload as (typeof queries)[number]

      queries.push(request)

      assert.equal(request.pageSize, 15)

      const matches = (restored ? results : [...results, thread]).filter(
        (item) => item.name.includes(request.query),
      )
      const pageCount = Math.max(
        1,
        Math.ceil(matches.length / request.pageSize),
      )
      const page = Math.min(pageCount, request.page)

      return {
        threads: matches.slice(
          (page - 1) * request.pageSize,
          page * request.pageSize,
        ),
        page,
        pageCount,
      }
    }

    if (action === 'thread.unarchive') {
      calls++

      assert.deepEqual(payload, { projectId: project.id, threadId: thread.id })

      return new Promise((resolve, reject) => {
        restore = { resolve, reject }
      })
    }

    assert.equal(action, 'thread.list')

    return {
      threads: [{ ...thread, archived: false, readOnly: false }],
      nextCursor: null,
    }
  })
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/settings/ArchivedSessionsSection.vue',
      import.meta.url,
    ),
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () => h(component, { connected: true }),
  })

  app.use(pinia)

  app.mount(root)

  try {
    await new Promise<void>((resolve) => setImmediate(resolve))
    const nextPage = find(
      root,
      (element) => element.props['aria-label'] === '下一页',
    )!

    await (nextPage.props.onClick as () => Promise<void>)()

    await nextTick()

    assert.equal(queries.at(-1)?.page, 2)

    const search = find(
      root,
      (element) => element.props['aria-label'] === '搜索归档会话',
    )!

    ;(search.props.onInput as (event: unknown) => void)({
      detail: { value: '旧' },
    })

    ;(search.props.onInput as (event: unknown) => void)({
      detail: { value: '旧聊天' },
    })

    await new Promise((resolve) => setTimeout(resolve, 250))

    assert.deepEqual(
      queries.map(({ page, query }) => [page, query]),
      [
        [1, ''],
        [2, ''],
        [1, '旧聊天'],
      ],
    )

    const button = find(
      root,
      (element) => element.props['aria-label'] === '恢复会话：旧聊天',
    )!
    const click = button.props.onClick as () => Promise<void>
    const pending = click()

    await nextTick()

    assert.equal(button.props.disabled, true)

    await click()

    assert.equal(calls, 1)

    restore!.reject(new Error('电脑暂不可用'))

    await pending

    await nextTick()

    assert.equal(button.props.disabled, false)

    assert.ok(find(root, (element) => element.props.role === 'alert'))

    const retry = click()

    restored = true

    restore!.resolve({
      thread: { ...thread, archived: false, readOnly: false },
      project,
    })

    await retry

    await nextTick()

    assert.deepEqual(projects.archives.threads, [])

    assert.equal(projects.groups[0].threads[0].id, thread.id)

    assert.equal(projects.groups[0].threads[0].readOnly, false)

    assert.equal(
      find(
        root,
        (element) => element.props['aria-label'] === '恢复会话：旧聊天',
      ),
      undefined,
    )
  } finally {
    app.unmount()
  }
})
