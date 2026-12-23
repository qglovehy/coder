import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref } from 'vue'
import {
  workspaceActions,
  WorkspaceCancelled,
} from '../src/services/assistantWorkspace'
import { transport } from '../src/services/transport'
import { restoreKnowledgeFile } from '../src/services/knowledgeFiles'
import type { PickedAttachment } from '../src/services/attachmentPicker'
import type {
  RemoteConversation,
  RemoteThreadUsage,
} from '@coder/protocol/remote'
import { assistantWorkProject } from '../../../packages/feature-catalog/src/workspace'
import type { AssistantTurn } from '@coder/protocol/assistant'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'
const project = { id: 'p1', name: '样例' }
const events: string[] = []
const actions = workspaceActions({
  active: () => true,
  add: (item) => events.push('add ' + item.id),
  start: async (id) => {
    events.push('start ' + id)
  },
  open: async (item) => {
    events.push('open ' + item.id)
  },
  progress: () => {},
  importedFile: () => undefined,
})

test('小R按指定会话查询 Key、订阅窗口及其他额度，会话状态也使用对应接入', async (t) => {
  const current = { id: 'open', projectId: 'p1', name: '当前聊天', turns: [] }
  const target = { id: 'target', projectId: 'p1', name: '指定聊天', turns: [] }
  const resetsAt = Math.floor(Date.now() / 1000) + 3600
  let active = true
  const key: RemoteThreadUsage = {
    projectId: 'p1',
    threadId: 'target',
    execution: { provider: 'api-test', model: 'key-model' },
    usage: {
      buckets: [],
      fetchedAt: Date.now(),
      apiUsage: {
        remaining: 9.99,
        used: 0.01,
        total: 10,
        unit: 'USD',
        unlimited: false,
        expiresAt: null,
        windows: [
          { name: '月度', used: 1, total: 50, remaining: 49, resetsAt },
        ],
      },
    },
  }
  const subscription: RemoteThreadUsage = {
    projectId: 'p1',
    threadId: 'open',
    execution: { provider: 'codex2', model: 'subscription-model' },
    usage: {
      fetchedAt: Date.now(),
      buckets: [
        {
          id: 'codex',
          name: 'Codex',
          primary: { usedPercent: 75, windowDurationMins: 300, resetsAt },
          secondary: { usedPercent: 90, windowDurationMins: 10080, resetsAt },
        },
        {
          id: 'extra',
          name: '扩展',
          primary: { usedPercent: 20, windowDurationMins: 60, resetsAt },
          secondary: null,
        },
      ],
    },
  }
  let loseConnection = false
  const ui = workspaceActions({
    active: () => active,
    threadUsageEnabled: true,
    workspaceQueriesEnabled: true,
    status: (name, context) => '会话进度\n模型 · ' + name + '\n' + context,
    currentProject: 'p1',
    currentThread: current as RemoteConversation,
    add: () => assert.fail('查询不得添加项目'),
    start: async () => assert.fail('查询不得新建会话'),
    open: async () => assert.fail('查询不得切换会话'),
    progress: () => {},
    importedFile: () => undefined,
  })

  t.mock.method(
    transport,
    'request',
    async (
      action: string,
      payload?: { projectId: string; threadId?: string },
    ) => {
      if (action === 'project.list') {
        return [project]
      }

      assert.equal(payload?.projectId, 'p1')

      if (action === 'thread.list') {
        return { threads: [current, target] }
      }

      if (action === 'thread.context') {
        const threadId = payload?.threadId

        return {
          threadId,
          context:
            threadId === 'target'
              ? { usedTokens: 16384, contextWindow: 65536 }
              : null,
        }
      }

      assert.equal(action, 'thread.usage')

      active = !loseConnection

      return payload?.threadId === 'target' ? key : subscription
    },
  )

  const detail = await ui['thread.usage']({
    project: '样例',
    thread: '指定聊天',
  })

  assert.ok(detail.includes('模型 · key-model'))

  assert.ok(detail.includes('Key 剩余额度 · $9.99'))

  assert.ok(detail.includes('Key 已用额度 · $0.01'))

  assert.ok(detail.includes('月度剩余额度 · $49.00 / $50.00'))

  assert.ok(!detail.includes('5 小时'))
  const status = await ui['thread.status']({})

  assert.ok(status.includes('模型 · subscription-model'))

  assert.ok(status.includes('5 小时剩余额度 · 25%'))

  assert.ok(status.includes('1 周剩余额度 · 10%'))

  assert.ok(status.includes('扩展 1 小时剩余额度 · 80%'))

  assert.ok(status.includes('当前接入尚未返回用量'))

  const targetArgs = { project: '样例', thread: '指定聊天' }
  const targetContext = await ui['thread.context'](targetArgs)
  const targetStatus = await ui['thread.status'](targetArgs)

  assert.ok(targetContext.includes('指定聊天\n上下文 · 16384/65536'))

  assert.ok(targetStatus.includes('上下文 · 16384/65536'))

  assert.ok(targetStatus.includes('Key 剩余额度 · $9.99'))

  await assert.rejects(
    ui['thread.usage']({ project: 'D:\\未注册', thread: '指定聊天' }),
    new RegExp('尚未加入项目'),
  )

  loseConnection = true

  await assert.rejects(ui['thread.usage']({}), new RegExp('工作区已变化'))
})

test('只指定项目时沿用原会话，其他项目的聊天不影响选择', async (t) => {
  const original = {
    id: 'original',
    projectId: project.id,
    name: '原会话',
    turns: [],
  }
  const other = {
    id: 'other',
    projectId: project.id,
    name: '另一会话',
    turns: [],
  }
  const reads: string[] = []
  let selected = 1
  let archived = false
  const ui = {
    active: () => true,
    workspaceQueriesEnabled: true,
    currentProject: 'elsewhere',
    currentThread: { ...other, projectId: 'elsewhere' } as RemoteConversation,
    choose: async (title: string, options: string[]) => {
      assert.equal(title, '你指的是哪个会话？')

      assert.deepEqual(options, ['原会话', '另一会话'])

      return selected
    },
    add: () => assert.fail('查询不得添加项目'),
    start: async () => assert.fail('查询不得新建会话'),
    open: async () => assert.fail('查询不得切换会话'),
    progress: () => {},
    importedFile: () => undefined,
  }

  t.mock.method(transport, 'request', async (action: string, payload) => {
    if (action === 'project.list') {
      return [project]
    }

    assert.equal(payload.projectId, project.id)

    if (action === 'thread.list') {
      return { threads: [{ ...original, archived }, other] }
    }

    assert.equal(action, 'thread.context')

    reads.push(payload.threadId)

    return { threadId: payload.threadId, context: null }
  })
  const args = { project: project.name }
  const fromOriginal = workspaceActions({
    ...ui,
    originalConversation: { projectId: project.id, threadId: original.id },
  })

  assert.ok((await fromOriginal['thread.status'](args)).startsWith('原会话\n'))

  assert.deepEqual(reads, ['original'])

  const fromAnotherProject = workspaceActions({
    ...ui,
    originalConversation: { projectId: 'elsewhere', threadId: other.id },
  })

  assert.ok(
    (await fromAnotherProject['thread.context'](args)).startsWith('另一会话\n'),
  )

  assert.deepEqual(reads, ['original', 'other'])

  selected = -1

  await assert.rejects(
    fromAnotherProject['thread.status'](args),
    WorkspaceCancelled,
  )

  archived = true

  await assert.rejects(
    fromOriginal['thread.status'](args),
    new RegExp('原会话已不在项目列表'),
  )

  assert.deepEqual(reads, ['original', 'other'])
})

/** 加载项目进展面板并替换测试无关的展示组件。
 * @param platform 目标平台。
 */
function progressPanel(platform: 'app' | 'h5') {
  return compileComponent(
    new URL(
      '../src/pages/workspace/components/assistant/AssistantTaskProgress.vue',
      import.meta.url,
    ),
    {
      '@/store/preferences': {
        usePreferencesStore: () => ({ mixedAnswerEnabled: false }),
      },
      '../chat/MessageContent.vue': { render: () => null },
      '../chat/MixedMessageActions.vue': { render: () => null },
    },
    {},
    platform,
  )
}

test('项目进展进入会话和收到新记录时置底，状态变化保留手动滚动位置', async (t) => {
  const progress = Array.from({ length: 10 }, (_, i) => ({
    at: 1000 * i,
    text: '已核对第 ' + (i + 1) + ' 项',
  }))
  const task = ref({ progress, earlierProgressCount: 0 })
  const session = ref('first-session')
  const status = ref<'running' | 'failed' | 'completed'>('running')
  const panel = progressPanel('h5')
  const root = node('root')
  const scrolls: ScrollToOptions[] = []
  const app = renderer((type) =>
    Object.assign(node(type), {
      scrollTop: 0,
      scrollHeight: 500,
      /** 记录滚动请求并更新测试节点的位置。
       * @param options 请求的目标位置和滚动方式。
       */
      scrollTo(options: ScrollToOptions) {
        scrolls.push(options)

        this.scrollTop = options.top ?? 0
      },
    }),
  ).createApp({
    render: () =>
      h(panel, {
        turn: {
          id: 'project-turn',
          session: session.value,
          feature: { status: status.value, task: task.value },
        } as AssistantTurn,
      }),
  })
  const viewport = () =>
    find(root, (entry) => entry.props.role === 'region') as
      | (ReturnType<typeof node> & { scrollTop: number; scrollHeight: number })
      | undefined

  app.mount(root)

  t.after(() => app.unmount())

  await nextTick()

  const region = viewport()

  assert.ok(region)

  assert.equal(region.props['aria-label'], '项目进展记录')

  const toggle = () =>
    find(
      root,
      (entry) =>
        entry.props['aria-controls'] === 'assistant-progress-project-turn',
    )!

  assert.equal(toggle().props['aria-expanded'], true)

  const onScroll = region.props.onScroll as (event: {
    currentTarget: typeof region
  }) => void
  const hasFade = () =>
    String(region.props.class).split(' ').includes('has-earlier-progress')

  assert.equal(region.scrollTop, region.scrollHeight)

  assert.equal(scrolls.at(-1)?.behavior, 'instant')

  region.scrollTop = 0

  onScroll({ currentTarget: region })

  status.value = 'failed'

  await nextTick()

  assert.equal(region.scrollTop, 0)

  assert.equal(scrolls.length, 1)

  assert.equal(hasFade(), false)

  session.value = 'next-session'

  await nextTick()

  assert.equal(region.scrollTop, region.scrollHeight)

  assert.equal(scrolls.at(-1)?.behavior, 'instant')

  assert.equal(hasFade(), true)

  region.scrollTop = 0

  onScroll({ currentTarget: region })

  const arrival = { at: 95000, text: '已收到验收结果' }

  task.value = { ...task.value, progress: [...progress, arrival] }

  await nextTick()

  assert.equal(region.scrollTop, region.scrollHeight)

  assert.equal(scrolls.at(-1)?.behavior, 'auto')

  assert.equal(hasFade(), true)

  region.scrollTop = 0

  onScroll({ currentTarget: region })

  task.value = {
    ...task.value,
    progress: [
      ...progress.slice(1),
      arrival,
      { at: 96000, text: '任务已停止' },
    ],
  }

  await nextTick()

  assert.equal(region.scrollTop, region.scrollHeight)

  assert.equal(scrolls.length, 4)

  status.value = 'completed'

  await nextTick()

  assert.equal(toggle().props['aria-expanded'], false)

  assert.equal(region.style.display, 'none')

  const click = () => (toggle().props.onClick as () => void)()

  click()

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(toggle().props['aria-expanded'], true)

  assert.notEqual(region.style.display, 'none')

  assert.equal(scrolls.at(-1)?.behavior, 'instant')

  click()

  await nextTick()

  assert.equal(toggle().props['aria-expanded'], false)

  assert.equal(region.style.display, 'none')
})

test('App 项目进展打开会话直接定位底部，新增记录启用平滑滚动', async (t) => {
  const turn = ref({
    id: 'project-turn',
    session: 'first-session',
    feature: { task: { progress: [{ at: 1000, text: '验收中' }] } },
  })
  const panel = progressPanel('app')
  const root = node('root')
  const app = renderer().createApp({
    render: () => h(panel, { turn: turn.value as AssistantTurn }),
  })

  app.mount(root)

  t.after(() => app.unmount())

  await nextTick()

  await new Promise<void>((resolve) => setImmediate(resolve))

  const scroller = find(root, 'scroll-view')

  assert.ok(scroller)

  const firstTarget = scroller.props['scroll-into-view']

  assert.ok(
    firstTarget && find(root, (entry) => entry.props.id === firstTarget),
  )

  assert.equal(scroller.props['scroll-with-animation'], false)

  turn.value.feature.task.progress.push({ at: 2000, text: '验收完成' })

  await nextTick()

  const newTarget = scroller.props['scroll-into-view']

  assert.notEqual(newTarget, firstTarget)

  assert.ok(newTarget && find(root, (entry) => entry.props.id === newTarget))

  assert.equal(scroller.props['scroll-with-animation'], true)

  turn.value = { ...turn.value, session: 'next-session' }

  await nextTick()

  assert.notEqual(scroller.props['scroll-into-view'], newTarget)

  assert.equal(scroller.props['scroll-with-animation'], false)
})

test('获取智能体列表读取共享名称和描述', async (t) => {
  t.mock.method(transport, 'request', async (action: string) => {
    assert.equal(action, 'settings.agents')

    return {
      revision: 1,
      library: {
        activeId: 'ai-full-stack',
        categories: [
          { id: 'ai-full-stack', name: 'AI全栈', instructions: '完整提示词' },
          {
            id: 'prompt-review',
            name: '编辑',
            description: '检查措辞',
            instructions: '不要展示',
          },
        ],
      },
    }
  })

  assert.equal(
    await actions['agent.list']({}),
    'AI全栈 · 未填写描述\n编辑 · 检查措辞',
  )
})

test('新项目任务由电脑端确认后创建，客户端不匹配同名已有项目', async (t) => {
  const request = t.mock.method(transport, 'request', async () =>
    assert.fail('不应查询已有项目'),
  )
  let dispatched = 0
  const ui = workspaceActions({
    active: () => true,
    dispatchNewProject: async () => {
      dispatched++
    },
    add: () => assert.fail('客户端不应添加项目'),
    start: async () => assert.fail('客户端不应打开草稿'),
    open: async () => assert.fail('客户端不应打开已有会话'),
    progress: () => {},
    importedFile: () => undefined,
  })

  await ui['project.task']({
    project: '网页小游戏',
    goal: '开发游戏',
    agent: 'AI全栈',
    task: '实现贪吃蛇',
    acceptance: '可在浏览器开始游戏',
  })

  assert.equal(dispatched, 1)

  assert.equal(request.mock.callCount(), 0)
})

test('项目菜单按电脑顺序读出，独立任务直接交给小R工作目录', async (t) => {
  const dispatched: string[] = []
  let active = true
  let projects = [
    { id: 'second', name: '后台' },
    { id: 'general-chat', name: '聊天' },
    { id: 'first', name: '商城' },
    assistantWorkProject,
  ]
  const ui = workspaceActions({
    active: () => active,
    add: () => assert.fail('读取不能添加项目'),
    start: async () => assert.fail('读取不能打开会话'),
    open: async () => assert.fail('读取不能打开会话'),
    dispatch: async ({ id }) => {
      dispatched.push(id)
    },
    progress: () => {},
    importedFile: () => undefined,
  })
  const read = t.mock.method(transport, 'request', async (action: string) => {
    assert.equal(action, 'project.list')

    return projects
  })

  assert.equal(await ui['project.list']({}), '• 后台\n• 商城')

  projects = [assistantWorkProject]

  assert.equal(await ui['project.list']({}), '项目菜单里还没有添加项目。')

  for (const project of [
    assistantWorkProject.id,
    assistantWorkProject.name,
    '小R同学工作目录',
  ]) {
    await ui['project.task']({
      project,
      goal: '打开计算器',
      agent: 'AI全栈',
      task: '打开计算器',
      acceptance: '确认窗口可见',
    })
  }

  assert.deepEqual(dispatched, Array(3).fill(assistantWorkProject.id))

  active = false

  await assert.rejects(ui['project.list']({}), new RegExp('工作区已变化'))

  assert.equal(read.mock.callCount(), 2)
})

test('项目未加入列表时按用户给出的现有路径添加并派发', async (t) => {
  const events: string[] = []
  const ui = workspaceActions({
    active: () => true,
    add: (item) => events.push('add ' + item.id),
    start: async () => assert.fail('派发任务不应先打开空草稿'),
    open: async () => {},
    dispatch: async (item) => events.push('dispatch ' + item.id),
    progress: () => {},
    importedFile: () => undefined,
  })

  t.mock.method(
    transport,
    'request',
    async (action: string, input?: { path?: string; name?: string }) => {
      if (action === 'project.list') {
        return []
      }

      if (action === 'directory.list') {
        assert.equal(input?.path, 'D:\\Project\\ABC')

        return { path: input.path }
      }

      assert.equal(action, 'project.add')

      assert.equal(input?.path, 'D:\\Project\\ABC')

      assert.equal(input?.name, 'ABC')

      return { id: 'abc', name: 'ABC', path: input.path }
    },
  )

  await ui['project.task']({
    project: 'D:\\Project\\ABC',
    goal: '修复缺陷',
    agent: 'AI全栈',
    task: '检查并修复缺陷',
    acceptance: '缺陷修复并验证',
  })

  assert.deepEqual(events, ['add abc', 'dispatch abc'])
})

test('项目路径不存在时停止，不创建项目文件夹', async (t) => {
  const actions: string[] = []
  const ui = workspaceActions({
    active: () => true,
    add: () => assert.fail('路径不存在时不能添加项目'),
    start: async () => {},
    open: async () => {},
    dispatch: async () => assert.fail('路径不存在时不能派发'),
    progress: () => {},
    importedFile: () => undefined,
  })

  t.mock.method(transport, 'request', async (action: string) => {
    actions.push(action)

    if (action === 'project.list') {
      return []
    }

    if (action === 'directory.list') {
      throw new Error('目录不存在')
    }

    assert.fail('路径不存在时不应创建目录或项目')
  })

  await assert.rejects(
    ui['project.task']({
      project: 'D:\\Project\\Missing',
      goal: '修复缺陷',
      agent: 'AI全栈',
      task: '检查并修复缺陷',
      acceptance: '缺陷修复并验证',
    }),
    new RegExp('无法在该路径找到现有文件夹'),
  )

  assert.deepEqual(actions, ['project.list', 'directory.list'])
})

test('按指定目录、盘符或用户目录创建，禁止路径穿越', async (t) => {
  const added: string[] = []

  t.mock.method(
    transport,
    'request',
    async (action: string, input: { name: string; path: string }) => {
      if (action === 'directory.list') {
        if (input.path === 'D:\\missing') {
          throw new Error('目录不存在')
        }

        return { path: input.path === '~' ? 'C:\\Users\\user' : input.path }
      }

      if (action === 'directory.create') {
        return {
          path:
            input.path.replace(new RegExp('[\\\\/]$'), '') + '\\' + input.name,
        }
      }

      assert.equal(action, 'project.add')

      added.push(input.path)

      return project
    },
  )

  for (const path of ['D:\\repo', 'D:', 'D:\\missing', undefined]) {
    await actions['project.add']({ name: '样例', path })
  }

  assert.deepEqual(added, [
    'D:\\repo',
    'D:\\样例',
    'D:\\missing',
    'C:\\Users\\user\\样例',
  ])

  assert.deepEqual(
    events.splice(0),
    Array(4).fill(['add p1', 'start p1']).flat(),
  )

  await assert.rejects(
    actions['project.add']({ name: '样例', path: 'D:\\a\\..\\b' }),
    new RegExp('绝对路径'),
  )
})

test('跨页同名会话不猜测，忽略其他项目，按唯一编号归档', async (t) => {
  const calls: string[] = []

  t.mock.method(
    transport,
    'request',
    async (action: string, input: { cursor: string; threadId: string }) => {
      if (action === 'project.list') {
        return [project]
      }

      if (action === 'thread.list') {
        return {
          threads: [
            { name: '讨论', id: input.cursor ? 'b' : 'a', projectId: 'p1' },
            { name: '越界', id: 'c', projectId: 'p2' },
          ],
          nextCursor: input.cursor ? null : 'more',
        }
      }

      assert.equal(action, 'thread.archive')

      calls.push(input.threadId)
    },
  )

  await assert.rejects(
    actions['thread.archive']({ project: '样例', thread: '讨论' }),
    new RegExp('重名'),
  )

  await assert.rejects(
    actions['thread.open']({ project: '样例', thread: '越界' }),
    new RegExp('没有找到'),
  )

  await actions['thread.archive']({ project: '样例', thread: 'b' })

  await actions['thread.open']({ project: '样例', thread: 'a' })

  await actions['thread.new']({ project: '样例' })

  await actions['chat.new']({})

  assert.deepEqual(calls, ['b'])

  assert.deepEqual(events.splice(0), ['open a', 'start p1', 'start undefined'])
})

test('项目和会话支持关键词，多项可选，归档前核对完整对象', async (t) => {
  const selected: string[] = []
  const ui = workspaceActions({
    active: () => true,
    add: () => {},
    start: async () => {},
    importedFile: () => undefined,
    progress: () => {},
    open: async (item) => {
      selected.push(item.id)
    },
    choose: async (_, options) => {
      assert.deepEqual(options, ['接口设计', '接口联调'])

      return 1
    },
    confirmArchive: async (project, title) => {
      assert.deepEqual([project, title], ['电商平台', '接口设计'])

      return false
    },
  })

  t.mock.method(transport, 'request', async (action: string) => {
    if (action === 'project.list') {
      return [{ id: 'p1', name: '电商平台' }]
    }

    assert.equal(action, 'thread.list')

    return {
      threads: ['接口设计', '接口联调'].map((name, i) => ({
        name,
        id: String(i),
        projectId: 'p1',
      })),
    }
  })

  await ui['thread.open']({ project: '电商', thread: '设计' })

  await ui['thread.open']({ project: '电商', thread: '接口' })

  assert.deepEqual(selected, ['0', '1'])

  await assert.rejects(
    ui['thread.archive']({ project: '电商', thread: '设计' }),
    WorkspaceCancelled,
  )
})

test('切换连接后不向新设备提交备份还原请求', async (t) => {
  let current = true
  const calls: string[] = []

  t.mock.method(transport, 'request', async (action: string) => {
    calls.push(action)

    if (action === 'knowledge.backupBegin') {
      return { id: 'temp' }
    }

    current = false

    return { offset: 3 }
  })
  const file = {
    name: 'sample.zip',
    size: 3,
    read: async () => 'AAAA',
  } as PickedAttachment

  await assert.rejects(
    restoreKnowledgeFile(
      file,
      () => {},
      () => current,
    ),
    new RegExp('连接已变化'),
  )

  assert.deepEqual(calls, ['knowledge.backupBegin', 'knowledge.backupChunk'])
})

test('知识库执行结果以服务回执为准', async (t) => {
  const note = { title: '标题', section: '自定义', markdown: '原文' }

  t.mock.method(
    transport,
    'request',
    async (action: string, input: unknown) => {
      if (action === 'knowledge.export') {
        return { name: 'backup.zip' }
      }

      assert.equal(action, 'knowledge.createNote')

      assert.deepEqual(input, { ...note, category: 'knowledge' })

      return { id: 'saved' }
    },
  )

  assert.match(await actions['note.add'](note), new RegExp('自定义'))

  assert.match(await actions['knowledge.export']({}), new RegExp('backup.zip'))

  await assert.rejects(actions['knowledge.import']({}), new RegExp('请选择'))
})

test('技能读写复用目录版本，同名选择来源，拒绝只读和取消删除', async (t) => {
  const writes: unknown[] = []
  const original = {
    id: '1',
    revision: 'rev',
    name: 'daily',
    description: '工作日报',
    body: '工作清单',
    markdown: '技能原文',
    source: 'shared',
    editable: true,
  }
  let allow = false
  const ui = workspaceActions({
    active: () => true,
    add: () => {},
    start: async () => {},
    open: async () => {},
    progress: () => {},
    importedFile: () => undefined,
    choose: async (_, options) => {
      assert.deepEqual(options, ['daily · CodeR 共享', 'daily · 系统或插件'])

      return 0
    },
    confirmSkill: async (target, remove) => {
      assert.match(target, new RegExp('CodeR 共享'))

      return !remove || allow
    },
  })

  t.mock.method(
    transport,
    'request',
    async (action: string, input: unknown) => {
      switch (action) {
        case 'settings.skills':
          return {
            skills: [
              original,
              { ...original, id: '2', source: 'external', editable: false },
            ],
          }
        case 'settings.skillRead':
          assert.deepEqual(input, { id: '1' })

          return original
        case 'settings.skillSave':
          writes.push(input)

          return original
        case 'settings.skillDelete':
          writes.push(input)

          return { deleted: true }
        default:
          throw new Error(action)
      }
    },
  )

  assert.match(await ui['skill.list']({ query: '工作' }), new RegExp('只读'))

  assert.match(
    await ui['skill.read']({ skill: 'daily' }),
    new RegExp('技能原文'),
  )

  await assert.rejects(
    ui['skill.delete']({ skill: 'daily', source: 'external' }),
    new RegExp('只读'),
  )

  await assert.rejects(
    ui['skill.delete']({ skill: 'daily' }),
    WorkspaceCancelled,
  )

  assert.deepEqual(writes, [])
  const draft = { name: 'daily', description: '工作日报', body: '工作清单' }

  await ui['skill.create'](draft)

  await ui['skill.update']({ skill: 'daily', append: '明日计划' })

  await assert.rejects(
    ui['skill.update']({ skill: 'daily', append: 'x', body: 'y' }),
  )

  allow = true

  await ui['skill.delete']({ skill: 'daily', source: 'shared' })

  assert.deepEqual(writes, [
    draft,
    { ...draft, body: '工作清单\n\n明日计划', id: '1', revision: 'rev' },
    { id: '1', revision: 'rev' },
  ])
})

test('派发前核对项目，项目和智能体均只提交确认过的操作', async (t) => {
  const calls: string[] = []
  const ui = workspaceActions({
    active: () => true,
    add: () => {},
    start: async () => {},
    open: async () => {},
    progress: () => {},
    importedFile: () => undefined,
    choose: async () => 0,
    dispatch: async (project) => {
      calls.push(project.id)
    },
    saveAgent: async () => {
      calls.push('agent')
    },
  })

  t.mock.method(transport, 'request', async () => [project])

  await ui['agent.create']({ name: '测试', instructions: '验证程序' })

  await ui['agent.update']({ agent: '测试', append: '验证输入。' })

  await ui['project.task']({
    project: '样',
    goal: '验收',
    agent: '测试',
    task: '运行',
    acceptance: '能打开',
  })

  assert.deepEqual(calls, ['agent', 'agent', 'p1'])
})
