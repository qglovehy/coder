import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, reactive } from 'vue'
import type { RemoteItem } from '../src/types/protocol'
import { activitySummary } from '../src/services/toolPresentation'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

test('折叠摘要保留运行、失败和拒绝状态，单条命令仍显示命令标题', () => {
  assert.deepEqual(
    activitySummary([
      { id: '1', type: 'reasoning', text: '', status: 'inProgress' },
      { id: '2', type: 'commandExecution', text: '$ test', status: 'failed' },
      { id: '3', type: 'webSearch', text: '', status: 'declined' },
    ]),
    {
      title: '执行过程 · 1 条命令 · 1 段思考 · 1 次搜索',
      status: '正在运行 · 1 项失败 · 1 项已拒绝',
    },
  )

  assert.equal(
    activitySummary([
      {
        id: '1',
        type: 'commandExecution',
        text: '$ test\nresult',
        status: 'completed',
      },
    ]).title,
    '已运行 test',
  )

  assert.deepEqual(activitySummary([]), {
    title: '执行过程',
    status: undefined,
  })
})

test('真实执行分组默认仅显示摘要，工具调用保留原顺序和详情，流式新增与重挂载保留选择', async () => {
  const collapse = compileComponent(
    new URL('../src/components/CollapsePanel.vue', import.meta.url),
    { './AppIcon.vue': { render: () => null } },
  )
  const message = compileComponent(
    new URL(
      '../src/pages/workspace/components/chat/MessageContent.vue',
      import.meta.url,
    ),
    {
      '../../../../components/CollapsePanel.vue': collapse,
      '../../../../components/AppIcon.vue': { render: () => null },
      '@/components/MarkdownContent.vue': { render: () => null },
      '@/components/MixedAnswerContent.vue': { render: () => null },
      './MessageAttachments.vue': { render: () => null },
    },
  )
  const group = compileComponent(
    new URL(
      '../src/pages/workspace/components/chat/ActivityGroup.vue',
      import.meta.url,
    ),
    {
      '../../../../components/CollapsePanel.vue': collapse,
      './MessageContent.vue': message,
    },
  )
  const state = reactive({
    turnStatus: 'inProgress',
    expanded: false,
    expandedItems: new Set<string>(),
    items: [
      { id: 'think', type: 'reasoning', text: '分析详情' },
      {
        id: 'cmd',
        type: 'commandExecution',
        text: '$ test\n失败日志',
        status: 'failed',
      },
      { id: 'search', type: 'webSearch', text: '搜索结果' },
      {
        id: 'tool',
        type: 'toolCall',
        text: 'read_file\n文件内容',
        status: 'completed',
      },
      {
        id: 'files',
        type: 'fileChange',
        text: 'src/sample.ts\n-old\n+new',
        status: 'completed',
      },
    ] as RemoteItem[],
  })
  const parent = {
    render: () =>
      h(group, {
        ...state,
        turnId: 'turn',
        projectId: 'project',
        'onUpdate:expanded': (value: boolean) => {
          state.expanded = value
        },
        onItemExpanded: (key: string, value: boolean) => {
          if (value) {
            state.expandedItems.add(key)
          } else {
            state.expandedItems.delete(key)
          }
        },
      }),
  }
  const root = node('root')
  const app = renderer().createApp(parent)

  app.mount(root)

  assert.match(
    find(root, (entry) => entry.props.class === 'panel-title')!.text,
    new RegExp('1 条命令 · 1 段思考 · 1 次搜索 · 1 次工具调用 · 1 次文件变更'),
  )

  assert.equal(
    find(root, (entry) => entry.props.class === 'panel-status')!.text,
    '1 项失败',
  )

  assert.equal(
    find(root, (entry) => entry.text === '分析详情'),
    undefined,
  )

  assert.equal(
    find(root, (entry) => entry.text === 'read_file\n文件内容'),
    undefined,
  )

  ;(find(root, 'button')!.props.onClick as () => void)()

  await nextTick()
  const list = find(root, (entry) => entry.props.class === 'activity-items')!
  const entries = list.children.filter((entry) => entry.type === 'view')

  assert.deepEqual(
    entries.map(
      (entry) =>
        find(entry, (child) => child.props.class === 'panel-title')!.text,
    ),
    ['思考过程', '运行失败 test', '搜索网页', '工具调用', '文件变更'],
  )

  ;(find(entries[1], 'button')!.props.onClick as () => void)()

  await nextTick()

  assert.ok(find(root, (entry) => entry.text === '$ test\n失败日志'))

  ;(find(entries[3], 'button')!.props.onClick as () => void)()

  await nextTick()

  assert.ok(find(root, (entry) => entry.text === 'read_file\n文件内容'))

  assert.equal(
    find(root, (entry) => entry.text === 'src/sample.ts\n-old\n+new'),
    undefined,
  )

  ;(find(entries[4], 'button')!.props.onClick as () => void)()

  await nextTick()

  assert.ok(find(root, (entry) => entry.text === 'src/sample.ts\n-old\n+new'))

  state.items.push({
    id: 'more',
    type: 'reasoning',
    text: '后续分析',
    status: 'running',
  })

  await nextTick()

  assert.match(
    find(root, (entry) => entry.props.class === 'panel-title')!.text,
    new RegExp('2 段思考'),
  )

  assert.match(
    find(root, (entry) => entry.props.class === 'panel-status')!.text,
    new RegExp('正在运行 · 1 项失败'),
  )

  assert.ok(find(root, (entry) => entry.text === '$ test\n失败日志'))

  assert.ok(find(root, (entry) => entry.text === 'read_file\n文件内容'))

  app.unmount()
  const remounted = renderer().createApp(parent)

  remounted.mount(root)

  assert.equal(find(root, 'button')!.props['aria-expanded'], true)

  assert.ok(find(root, (entry) => entry.text === '$ test\n失败日志'))

  state.turnStatus = 'completed'

  await nextTick()

  assert.equal(
    find(root, (entry) => entry.props.class === 'panel-status')!.text,
    '1 项失败',
  )

  remounted.unmount()
})

test('文件变更计入折叠摘要，失败和运行状态保留，单条变更保留原标题', () => {
  const items: RemoteItem[] = [
    { id: 'first', type: 'fileChange', text: 'diff', status: 'inProgress' },
    { id: 'second', type: 'fileChange', text: 'diff', status: 'failed' },
  ]

  assert.deepEqual(activitySummary(items, 'inProgress'), {
    title: '执行过程 · 2 次文件变更',
    status: '正在运行 · 1 项失败',
  })

  assert.deepEqual(activitySummary(items, 'completed'), {
    title: '执行过程 · 2 次文件变更',
    status: '1 项失败',
  })

  assert.deepEqual(activitySummary([{ ...items[0], status: 'completed' }]), {
    title: '文件变更',
    status: '已完成',
  })
})

test('工具调用摘要显示次数和异常，任务结束后清除过期运行状态', () => {
  const items: RemoteItem[] = [
    { id: 'thinking', type: 'reasoning', text: '分析' },
    {
      id: 'running',
      type: 'toolCall',
      text: 'read_file',
      status: 'running',
    },
    {
      id: 'failed',
      type: 'mcpToolCall',
      text: 'run_command',
      status: 'failed',
    },
    {
      id: 'declined',
      type: 'mcpToolCall',
      text: 'write_file',
      status: 'declined',
    },
  ]

  assert.deepEqual(activitySummary(items, 'inProgress'), {
    title: '执行过程 · 1 段思考 · 3 次工具调用',
    status: '正在运行 · 1 项失败 · 1 项已拒绝',
  })

  assert.equal(
    activitySummary(items, 'completed').status,
    '1 项失败 · 1 项已拒绝',
  )

  assert.equal(activitySummary([items[1]], 'completed').status, undefined)

  assert.equal(items[1].status, 'running')
})

test('任务终态覆盖过期运行提示，保留真实失败和拒绝，不伪造命令成功', () => {
  const items: RemoteItem[] = [
    {
      id: 'running',
      type: 'commandExecution',
      text: '$ test',
      status: 'running',
    },
    {
      id: 'failure',
      type: 'commandExecution',
      text: '$ failed',
      status: 'failed',
    },
    { id: 'declined', type: 'webSearch', text: '', status: 'declined' },
  ]

  for (const status of ['completed', 'failed', 'interrupted']) {
    assert.equal(activitySummary(items, status).status, '1 项失败 · 1 项已拒绝')

    assert.equal(activitySummary([items[0]], status).title, '执行 test')

    assert.equal(activitySummary([items[0]], status).status, undefined)

    assert.equal(
      activitySummary(
        [{ id: 'thinking', type: 'reasoning', text: '', status: 'inProgress' }],
        status,
      ).status,
      undefined,
    )
  }

  assert.equal(items[0].status, 'running')
})
