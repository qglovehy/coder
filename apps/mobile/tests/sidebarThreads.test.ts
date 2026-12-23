import { compileSidebarComponent } from './helpers/sidebarRenderer'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { compileStyle, parse } from '@vue/compiler-sfc'
import { h, nextTick, reactive, ref } from 'vue'
import {
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'
import type { ProjectGroup } from '../src/store/project'

test('项目和聊天标题选中时无背景，会话仍保留悬浮背景', () => {
  const file = new URL(
    '../src/pages/workspace/components/sidebar/ProjectSidebar.vue',
    import.meta.url,
  )
  const { descriptor } = parse(readFileSync(file, 'utf8'))
  const compiled = compileStyle({
    source: descriptor.styles[0].content,
    filename: file.pathname,
    id: 'sidebar-background-test',
    preprocessLang: 'scss',
  })

  assert.deepEqual(compiled.errors, [])

  assert.doesNotMatch(
    compiled.code,
    new RegExp(
      '\\.project-toggle[^{}]*\\{[^}]*background(?:-color)?:\\s*(?!var\\(--transparent\\))',
    ),
  )

  assert.match(
    compiled.code,
    new RegExp(
      '\\.project-toggle\\.project-selected\\s*\\{[^}]*color:\\s*var\\(--neutral-ff\\)[^}]*font-weight:\\s*600',
    ),
  )

  assert.match(
    compiled.code,
    new RegExp(
      '\\.thread-row:not\\(\\.selected\\):hover\\s+\\.thread-row-heading\\s*\\{[^}]*background:\\s*var\\(--theme-option-hover\\)',
    ),
  )
})

test('选中会话使用文字高亮，不再绘制整行背景', () => {
  const source = readFileSync(
    new URL(
      '../src/pages/workspace/components/sidebar/ProjectSidebar.vue',
      import.meta.url,
    ),
    'utf8',
  )

  assert.doesNotMatch(
    source,
    new RegExp(
      '\\.thread-row\\.selected\\s+\\.thread-row-heading\\s*\\{[^}]*background\\s*:',
    ),
  )

  assert.match(
    source,
    new RegExp(
      '\\.thread-row\\.selected\\s+\\.thread-button\\s*\\{[^}]*--button-color:\\s*var\\(--neutral-ff\\)[^}]*font-weight:\\s*600',
    ),
  )
})

/** 收集模板中匹配样式的节点。
 * @param root 内存渲染树的根节点。
 * @param className 需要查找的组件样式类。
 */
function nodes(root: HostNode, className: string): HostNode[] {
  return [
    ...(String(root.props.class || '')
      .split(' ')
      .includes(className)
      ? [root]
      : []),
    ...root.children.flatMap((child) => nodes(child, className)),
  ]
}

/** 挂载真实侧栏，替换与列表交互无关的展示和平台拖动组件。
 * @param count 已加载的会话数量。
 * @param nextCursor 是否仍有下一页历史。
 * @param archived 是否包含归档分类。
 * @param currentThreadId 当前正在查看的会话标识。
 * @param platform 可选的 uni-app 条件编译目标。
 */
function mountSidebar(
  count: number,
  nextCursor: string | null = null,
  archived = false,
  currentThreadId = '',
  platform?: 'app' | 'h5',
) {
  const group: ProjectGroup = {
    id: 'project',
    name: '项目',
    path: 'D:/Project',
    threads: Array.from({ length: count }, (_, index) => ({
      id: String(index),
      projectId: 'project',
      name: '会话' + index,
      updatedAt: count - index,
      turns: [],
    })),
    nextCursor,
    loading: false,
    loaded: true,
    collapsed: false,
    error: '',
  }
  const state = reactive({
    groups: [group],
    assistantWorkspace: undefined as ProjectGroup | undefined,
    archives: {
      supported: archived,
      threads: [
        {
          id: 'archived',
          projectId: 'project',
          name: '归档记录',
          turns: [],
          updatedAt: 0,
        },
      ],
      nextCursor: null,
      loading: false,
      error: '',
      collapsed: false,
    },
  })
  const loads: unknown[][] = []
  const selections: unknown[][] = []
  const component = compileSidebarComponent(
    new URL(
      '../src/pages/workspace/components/sidebar/ProjectSidebar.vue',
      import.meta.url,
    ),
    {
      '../../../../components/AppIcon.vue': { render: () => null },
      '../../../../components/RefreshButton.vue': { render: () => null },
      '../../../../components/MotionPresence.vue': { render: () => null },
      '../../../../components/AppInput.vue': {
        props: ['modelValue'],
        emits: ['update:modelValue'],
        setup:
          (
            _props: unknown,
            { emit }: { emit: (name: string, value: string) => void },
          ) =>
          () =>
            h('input', {
              onInput: (value: string) => emit('update:modelValue', value),
            }),
      },
      '../../../../composables/useProjectDrag': {
        useProjectDrag: () => ({
          dragging: ref(''),
          target: ref(''),
          cancel: () => {},
          consumeClick: () => false,
        }),
      },
    },
    {},
    platform,
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        ...state,
        archives: archived ? state.archives : undefined,
        currentThreadId,
        currentProjectId: 'project',
        connected: true,
        busy: false,
        refreshing: false,
        manuallyRefreshing: false,
        reordering: false,
        status: 'connected',
        error: '',
        onLoad: (...args: unknown[]) => loads.push(args),
        onSelect: (...args: unknown[]) => selections.push(args),
        onToggle: (projectId: string) => {
          const group =
            projectId === state.assistantWorkspace?.id
              ? state.assistantWorkspace
              : state.groups.find((item) => item.id === projectId)

          if (group) {
            group.collapsed = !group.collapsed
          }
        },
        onToggleArchives: () =>
          (state.archives.collapsed = !state.archives.collapsed),
      }),
  })

  app.mount(root)

  return { root, app, state, loads, selections }
}

for (const platform of ['app', 'h5'] as const) {
  test(`${platform} 项目和归档会话显示技能名，保留选中行为`, async () => {
    const { root, app, state, selections } = mountSidebar(
      1,
      null,
      true,
      '',
      platform,
    )
    const thread = state.groups[0].threads[0]
    const name =
      '[$side-hustle-test](C:/Users/me/.codex/skills/side-hustle-test/SKILL.md) 评估项目'

    try {
      thread.name = name

      thread.running = true

      state.archives.threads[0].name = '[$side-hustle-test](C:/Users/me/...'

      await nextTick()

      const [active, archived] = nodes(root, 'thread-button')

      assert.equal(
        nodes(active, 'ellipsis')[0].text,
        '$side-hustle-test 评估项目',
      )

      assert.equal(
        active.props['aria-label'],
        '$side-hustle-test 评估项目，运行中',
      )

      assert.equal(nodes(archived, 'ellipsis')[0].text, '$side-hustle-test')

      ;(active.props.onClick as () => void)()

      ;(archived.props.onClick as () => void)()

      assert.deepEqual(selections, [
        ['project', '0'],
        ['project', 'archived', true],
      ])

      assert.equal(thread.name, name)
    } finally {
      app.unmount()
    }
  })

  test(`${platform} 聊天默认五条，可展开收起并手动分页，加载失败可重试`, async () => {
    const { root, app, state, loads } = mountSidebar(
      30,
      'next',
      false,
      '',
      platform,
    )
    const chat = state.groups[0]

    chat.id = 'general-chat'

    chat.name = '聊天'

    await nextTick()

    try {
      const list = nodes(root, 'chat-thread-list')[0]
      const toggle = () => nodes(list, 'thread-list-toggle')[0]
      const loadMore = () =>
        nodes(list, 'load-more').find((item) => item.text.trim() === '加载更多')

      assert.equal(nodes(root, 'chat-list-scroll').length, 0)

      assert.equal(nodes(list, 'thread-row').length, 5)

      assert.equal(toggle().props['aria-expanded'], false)

      assert.equal(loadMore(), undefined)

      assert.deepEqual(loads, [])

      ;(toggle().props.onClick as () => void)()

      await nextTick()

      assert.equal(nodes(list, 'thread-row').length, 30)

      assert.equal(toggle().props['aria-expanded'], true)

      assert.deepEqual(loads, [], '展开已加载会话不自动请求分页')

      ;(loadMore()!.props.onClick as () => void)()

      assert.deepEqual(loads, [['general-chat', true]])

      chat.loading = true

      await nextTick()

      assert.equal(loadMore()!.props.disabled, true)

      chat.loading = false

      chat.error = '读取失败'

      await nextTick()

      assert.equal(loadMore(), undefined)

      ;(nodes(list, 'error-text')[0].props.onClick as () => void)()

      assert.deepEqual(loads[1], ['general-chat', true])

      chat.error = ''

      chat.threads.push({
        id: 'next',
        projectId: chat.id,
        name: '下一页',
        updatedAt: 0,
        turns: [],
      })

      chat.nextCursor = null

      await nextTick()

      assert.equal(nodes(list, 'thread-row').length, 31)

      assert.equal(loadMore(), undefined)

      ;(toggle().props.onClick as () => void)()

      await nextTick()

      assert.equal(nodes(list, 'thread-row').length, 5)

      assert.equal(chat.threads.length, 31)

      ;(toggle().props.onClick as () => void)()

      await nextTick()

      assert.equal(nodes(list, 'thread-row').length, 31)

      const heading = nodes(root, 'project-toggle')[0]

      ;(heading.props.onClick as () => void)()

      await nextTick()

      assert.equal(chat.collapsed, true)

      ;(heading.props.onClick as () => void)()

      await nextTick()

      assert.equal(chat.collapsed, false)

      assert.equal(nodes(list, 'thread-row').length, 5)

      assert.equal(toggle().props['aria-expanded'], false)
    } finally {
      app.unmount()
    }
  })

  test(`${platform} 聊天位于全部项目下方，保留选择与折叠操作`, async () => {
    const { root, app, state, selections } = mountSidebar(
      1,
      null,
      false,
      '',
      platform,
    )
    const first = state.groups[0]

    state.groups.unshift({
      ...first,
      id: 'general-chat',
      name: '聊天',
      threads: [
        {
          id: 'chat-thread',
          projectId: 'general-chat',
          name: '普通聊天',
          updatedAt: 0,
          turns: [],
        },
      ],
    })

    state.groups.push({
      ...first,
      id: 'second-project',
      name: '第二项目',
      threads: [],
    })

    await nextTick()

    try {
      const headings = nodes(root, 'project-heading')

      assert.deepEqual(
        headings.map((heading) => heading.props['data-project-id']),
        ['project', 'second-project', 'general-chat'],
      )

      assert.deepEqual(
        state.groups.map((group) => group.id),
        ['general-chat', 'project', 'second-project'],
        '展示排序不修改项目持久化顺序',
      )

      const list = nodes(root, 'chat-thread-list')[0]

      assert.ok(list)

      assert.equal(nodes(root, 'chat-thread-list').length, 1)

      ;(nodes(list, 'thread-button')[0].props.onClick as () => void)()

      assert.deepEqual(selections, [['general-chat', 'chat-thread']])

      ;(nodes(headings[2], 'project-toggle')[0].props.onClick as () => void)()

      await nextTick()

      assert.equal(
        nodes(headings[2].parent!, 'thread-collapse')[0].props['aria-hidden'],
        true,
      )
    } finally {
      app.unmount()
    }
  })

  test(`${platform} 运行会话展示细环和明确状态，完成后恢复未读标记，选择和折叠行为不变`, async () => {
    const { root, app, state, selections } = mountSidebar(
      2,
      null,
      false,
      '0',
      platform,
    )

    try {
      state.groups[0].threads[0].name = '正在执行的长会话名称'

      state.groups[0].threads[0].running = true

      state.groups[0].threads[0].unread = true

      await nextTick()
      const rows = nodes(root, 'thread-row')
      const running = nodes(rows[0], 'thread-running')[0]
      const button = nodes(rows[0], 'thread-button')[0]

      assert.equal(find(running, 'text')?.text, '运行中')

      assert.equal(nodes(running, 'sidebar-running-indicator').length, 1)

      assert.equal(button.props['aria-label'], '正在执行的长会话名称，运行中')

      assert.equal(button.props['aria-current'], 'page')

      assert.equal(nodes(rows[0], 'thread-unread').length, 0)

      assert.equal(nodes(rows[1], 'thread-running').length, 0)

      assert.equal(
        nodes(rows[1], 'thread-button')[0].props['aria-label'],
        undefined,
      )

      ;(button.props.onClick as () => void)()

      assert.deepEqual(selections, [['project', '0']])

      state.groups[0].collapsed = true

      await nextTick()

      assert.equal(nodes(root, 'project-running').length, 1)

      state.groups[0].threads[0].running = false

      state.groups[0].collapsed = false

      await nextTick()

      assert.equal(nodes(root, 'project-running').length, 0)

      assert.equal(nodes(rows[0], 'thread-running').length, 0)

      assert.equal(nodes(rows[0], 'thread-unread').length, 1)

      assert.equal(button.props['aria-label'], undefined)

      assert.equal(button.props['aria-current'], 'page')
    } finally {
      app.unmount()
    }
  })
}

test('聊天与项目共用列表布局，不设置内部滚动区域或限高', () => {
  const file = new URL(
    '../src/pages/workspace/components/sidebar/ProjectSidebar.vue',
    import.meta.url,
  )
  const { descriptor } = parse(readFileSync(file, 'utf8'))
  const compiled = compileStyle({
    source: descriptor.styles[0].content,
    filename: file.pathname,
    id: 'chat-list-layout-test',
    preprocessLang: 'scss',
  })

  assert.deepEqual(compiled.errors, [])

  assert.doesNotMatch(
    descriptor.template!.content,
    new RegExp('ChatListScroll|chat-list-scroll|scrolltolower'),
  )

  assert.doesNotMatch(
    compiled.code,
    new RegExp(
      '\\.(?:chat-thread-list|thread-list)\\s*\\{[^}]*(?:max-height|overflow-y:\\s*(?:auto|scroll))',
    ),
  )
})

test('项目列表底部展示归档分类，点击以只读标识打开，分类可以收起', async () => {
  const { root, app, selections } = mountSidebar(1, null, true)
  const section = nodes(root, 'archive-section')[0]
  const select = nodes(section, 'thread-button')[0].props.onClick as () => void

  select()

  assert.deepEqual(selections, [['project', 'archived', true]])
  const toggle = nodes(section, 'archive-heading')[0].props
    .onClick as () => void

  toggle()

  await nextTick()

  assert.equal(nodes(section, 'thread-button').length, 0)

  app.unmount()
})

test('当前会话在普通与归档列表中均显示选中样式并可被辅助技术识别', () => {
  const active = mountSidebar(2, null, true, '1')

  try {
    const selected = nodes(active.root, 'selected')

    assert.equal(selected.length, 1)

    assert.equal(
      nodes(selected[0], 'thread-button')[0].props['aria-current'],
      'page',
    )

    assert.equal(
      nodes(nodes(active.root, 'thread-row')[0], 'thread-button')[0].props[
        'aria-current'
      ],
      undefined,
    )
  } finally {
    active.app.unmount()
  }

  const archived = mountSidebar(2, null, true, 'archived')

  try {
    const selected = nodes(archived.root, 'selected')

    assert.equal(selected.length, 1)

    assert.equal(
      nodes(selected[0], 'thread-button')[0].props['aria-current'],
      'page',
    )
  } finally {
    archived.app.unmount()
  }
})

test('项目默认五条，展开和收起独立于分页，搜索和额外加号已移除', async () => {
  const { root, app, loads } = mountSidebar(9, 'next')

  assert.equal(nodes(root, 'archive-section').length, 0)

  assert.equal(nodes(root, 'thread-row').length, 5)

  assert.equal(nodes(root, 'load-more').length, 1)

  ;(nodes(root, 'thread-list-toggle')[0].props.onClick as () => void)()

  await nextTick()

  assert.equal(nodes(root, 'thread-row').length, 9)

  assert.equal(nodes(root, 'load-more').length, 2)

  assert.equal(loads.length, 0)

  ;(nodes(root, 'thread-list-toggle')[0].props.onClick as () => void)()

  await nextTick()

  assert.equal(nodes(root, 'thread-row').length, 5)

  assert.equal(find(root, 'input'), undefined)

  assert.equal(nodes(root, 'group-add').length, 0)

  assert.equal(nodes(root, 'collapse-chevron').length, 0)

  app.unmount()
})

test('展开更多后关闭项目，再点击项目标题始终恢复前五条，已加载会话不丢失', async () => {
  const { root, app, state, loads } = mountSidebar(9, 'next')
  const toggleProject = nodes(root, 'project-toggle')[0].props
    .onClick as () => void

  try {
    for (let cycle = 0; cycle < 2; cycle += 1) {
      const expandThreads = nodes(root, 'thread-list-toggle')[0].props
        .onClick as () => void

      expandThreads()

      await nextTick()

      assert.equal(nodes(root, 'thread-row').length, 9)

      assert.equal(nodes(root, 'thread-list-toggle')[0].text.trim(), '收起显示')

      toggleProject()

      await nextTick()

      assert.equal(state.groups[0].collapsed, true)

      toggleProject()

      await nextTick()

      assert.equal(state.groups[0].collapsed, false)

      assert.equal(nodes(root, 'thread-row').length, 5)

      assert.equal(nodes(root, 'thread-list-toggle')[0].text.trim(), '展开显示')

      assert.equal(
        nodes(root, 'thread-list-toggle')[0].props['aria-expanded'],
        false,
      )

      assert.equal(state.groups[0].threads.length, 9)

      assert.deepEqual(loads, [])
    }
  } finally {
    app.unmount()
  }
})

test('小R工作目录超过五条时可展开和收起，重新打开恢复五条', async () => {
  const { root, app, state, loads } = mountSidebar(5)
  const workspace = state.groups[0]

  workspace.id = 'assistant-workspace'

  state.assistantWorkspace = workspace

  state.groups = []

  const threadButtons = () => nodes(root, 'thread-button')
  const listToggle = () => nodes(root, 'thread-list-toggle')[0]
  const clickListToggle = () => (listToggle().props.onClick as () => void)()

  try {
    await nextTick()

    assert.equal(threadButtons().length, 5)

    assert.equal(listToggle(), undefined)

    workspace.nextCursor = 'next'

    await nextTick()

    clickListToggle()

    assert.deepEqual(loads, [[workspace.id, true]])

    workspace.threads.push({
      id: 'older',
      projectId: workspace.id,
      name: '旧任务',
      updatedAt: 0,
      turns: [],
    })

    workspace.nextCursor = null

    await nextTick()

    assert.equal(threadButtons().length, 6)

    assert.equal(listToggle().text.trim(), '收起显示')

    clickListToggle()

    await nextTick()

    assert.equal(threadButtons().length, 5)

    assert.equal(listToggle().text.trim(), '展开显示')

    clickListToggle()

    await nextTick()

    assert.equal(threadButtons().length, 6)

    assert.deepEqual(loads, [[workspace.id, true]])

    const toggleWorkspace = nodes(root, 'project-toggle')[0].props
      .onClick as () => void

    toggleWorkspace()

    await nextTick()

    toggleWorkspace()

    await nextTick()

    assert.equal(threadButtons().length, 5)

    assert.equal(listToggle().props['aria-expanded'], false)

    assert.equal(workspace.threads.length, 6)
  } finally {
    app.unmount()
  }
})

for (const projectId of ['project', 'general-chat']) {
  test(`${projectId} 已有五条且存在下一页时，展开按需加载；收起保留会话`, async () => {
    const { root, app, state, loads } = mountSidebar(5, 'next')

    state.groups[0].id = projectId

    await nextTick()

    ;(nodes(root, 'thread-list-toggle')[0].props.onClick as () => void)()

    await nextTick()

    assert.deepEqual(loads, [[projectId, true]])

    state.groups[0].threads.push({
      id: 'new',
      projectId,
      name: '新增会话',
      updatedAt: 0,
      turns: [],
    })

    await nextTick()

    assert.equal(nodes(root, 'thread-row').length, 6)

    ;(nodes(root, 'thread-list-toggle')[0].props.onClick as () => void)()

    await nextTick()

    assert.equal(nodes(root, 'thread-row').length, 5)

    assert.equal(state.groups[0].threads.length, 6)

    app.unmount()
  })
}
