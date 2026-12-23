import { compileSidebarComponent } from './helpers/sidebarRenderer'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { Resvg } from '@resvg/resvg-js'
import sharp from 'sharp'
import { h, nextTick, reactive } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { assistantWorkProject } from '../../../packages/feature-catalog/src/workspace'
import { useProjectManagement } from '../src/composables/useProjectManagement'
import { message } from '../src/services/message'
import { transport } from '../src/services/transport'
import { useProjectStore, type ProjectGroup } from '../src/store/project'
import {
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'

test('导出菜单的下载与附件图标同时提供 SVG 和同步的 App PNG', () => {
  for (const name of ['download', 'attachment']) {
    const svg = readFileSync(
      new URL('../src/static/icons/' + name + '.svg', import.meta.url),
      'utf8',
    )
    const png = readFileSync(
      new URL('../src/static/icons/' + name + '.png', import.meta.url),
    )
    const expected = new Resvg(svg, { fitTo: { mode: 'width', value: 72 } })
      .render()
      .asPng()

    assert.deepEqual(png, expected)
  }
})

test('置顶图标由顶部横线和上箭头组成，APP PNG 与 SVG 保持同步', async () => {
  const svg = readFileSync(
    new URL('../src/static/icons/pin.svg', import.meta.url),
    'utf8',
  )
  const png = readFileSync(
    new URL('../src/static/icons/pin.png', import.meta.url),
  )
  const rendered = new Resvg(svg, { fitTo: { mode: 'width', value: 72 } })
    .render()
    .asPng()
  const { data, info } = await sharp(rendered)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })

  assert.equal(info.width, 72)

  assert.equal(info.height, 72)

  for (const x of [18, 36, 54]) {
    assert.ok(
      data[(12 * info.width + x) * info.channels + 3] > 0,
      '箭头上方应有完整横线',
    )
  }

  assert.equal(
    data[(18 * info.width + 36) * info.channels + 3],
    0,
    '横线与箭头之间保留间隙',
  )

  for (const y of [24, 60]) {
    assert.ok(
      data[(y * info.width + 36) * info.channels + 3] > 0,
      '保留向上的箭头和竖线',
    )
  }

  assert.deepEqual(png, rendered, 'APP 位图应由当前 SVG 按原有三倍尺寸导出')
})

/** 收集指定样式的节点。
 * @param root 当前节点。
 * @param name 要匹配的样式类。
 */
function nodes(root: HostNode, name: string): HostNode[] {
  return [
    ...(String(root.props.class || '')
      .split(' ')
      .includes(name)
      ? [root]
      : []),
    ...root.children.flatMap((child) => nodes(child, name)),
  ]
}

for (const platform of ['h5', 'app'] as const) {
  test(
    platform +
      ' 点击空项目后新会话归属该项目，折叠不丢选择，切会话后跟随新项目',
    async () => {
      /** 创建尚无会话的项目分组。
       * @param id 项目标识。
       */
      const group = (id: string): ProjectGroup => ({
        id,
        name: id,
        path: 'D:/' + id,
        threads: [],
        nextCursor: null,
        loading: false,
        loaded: true,
        collapsed: true,
        error: '',
      })
      const state = reactive({
        groups: [
          group('empty-project'),
          group('another-project'),
          { ...group('general-chat'), name: '聊天' },
        ],
        currentProjectId: 'general-chat',
        currentThreadId: 'chat-thread',
      })
      const created: (string | undefined)[] = []
      const selected: string[][] = []
      const component = compileSidebarComponent(
        new URL(
          '../src/pages/workspace/components/sidebar/ProjectSidebar.vue',
          import.meta.url,
        ),
        {
          '@/components/AppIcon.vue': { render: () => null },
          '@/components/MotionPresence.vue': { render: () => null },
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            ...state,
            connected: true,
            busy: false,
            loading: false,
            refreshing: false,
            manuallyRefreshing: false,
            reordering: false,
            status: 'connected',
            error: '',
            onCreate: (id?: string) => created.push(id),
            onToggle: (id: string) => {
              const project = state.groups.find((entry) => entry.id === id)!

              project.collapsed = !project.collapsed
            },
            onSelect: (projectId: string, threadId: string) =>
              selected.push([projectId, threadId]),
          }),
      })

      app.mount(root)

      try {
        const session = find(
          root,
          (element) => element.props['aria-label'] === '新会话',
        )!
        const project = nodes(root, 'project-toggle')[0]

        ;(project.props.onClick as () => void)()

        await nextTick()

        assert.equal(state.currentProjectId, 'general-chat')

        assert.equal(state.currentThreadId, 'chat-thread')

        assert.equal(session.props.disabled, false)

        ;(session.props.onClick as () => void)()

        assert.deepEqual(created, ['empty-project'])

        assert.match(
          String(session.props['data-tooltip']),
          new RegExp('empty-project'),
        )

        ;(project.props.onClick as () => void)()

        await nextTick()

        ;(session.props.onClick as () => void)()

        assert.equal(created.at(-1), 'empty-project')

        const chat = nodes(root, 'new-chat').find(
          (element) => !String(element.props.class).includes('new-session'),
        )!

        ;(chat.props.onClick as () => void)()

        ;(session.props.onClick as () => void)()

        assert.deepEqual(created.slice(-2), [undefined, 'general-chat'])

        ;(project.props.onClick as () => void)()

        await nextTick()

        state.currentThreadId = 'another-thread'

        state.currentProjectId = 'another-project'

        await nextTick()

        ;(session.props.onClick as () => void)()

        assert.equal(created.at(-1), 'another-project')

        ;(project.props.onClick as () => void)()

        await nextTick()

        state.groups = state.groups.filter(
          (entry) => entry.id !== 'empty-project',
        )

        await nextTick()

        ;(session.props.onClick as () => void)()

        assert.equal(created.at(-1), 'another-project')

        assert.deepEqual(selected, [])
      } finally {
        app.unmount()
      }
    },
  )

  test(
    platform + ' 顶部新会话使用文件夹图标并跟随当前项目，未就绪时不创建',
    async () => {
      const state = reactive({
        currentProjectId: 'current-project',
        connected: true,
        loading: false,
        busy: false,
      })
      const created: (string | undefined)[] = []
      const component = compileSidebarComponent(
        new URL(
          '../src/pages/workspace/components/sidebar/ProjectSidebar.vue',
          import.meta.url,
        ),
        {
          '@/components/AppIcon.vue': {
            props: ['name'],
            setup: (props: { name: string }) => () =>
              h('icon', { name: props.name }),
          },
          '@/components/MotionPresence.vue': { render: () => null },
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            ...state,
            groups: [],
            currentThreadId: 'current-thread',
            refreshing: false,
            manuallyRefreshing: false,
            reordering: false,
            status: 'connected',
            error: '',
            onCreate: (projectId?: string) => created.push(projectId),
          }),
      })

      app.mount(root)

      try {
        const actions = nodes(root, 'new-conversation-actions')[0]
        const chat = actions.children.find(
          (child) => child.props.class === 'new-chat',
        )!
        const session = find(
          actions,
          (child) => child.props['aria-label'] === '新会话',
        )!

        assert.ok(chat)

        assert.ok(session)

        assert.equal(find(session, 'icon')?.props.name, 'folder')

        assert.equal(session.props.disabled, false)

        ;(chat.props.onClick as () => void)()

        ;(session.props.onClick as () => void)()

        assert.deepEqual(created, [undefined, 'current-project'])

        state.currentProjectId = 'another-project'

        await nextTick()

        ;(session.props.onClick as () => void)()

        assert.equal(created.at(-1), 'another-project')

        for (const condition of [
          { currentProjectId: '' },
          { connected: false },
          { busy: true },
          { loading: true },
        ]) {
          Object.assign(state, {
            currentProjectId: 'current-project',
            connected: true,
            loading: false,
            busy: false,
            ...condition,
          })

          await nextTick()

          assert.equal(session.props.disabled, true)

          ;(session.props.onClick as () => void)()

          assert.equal(created.length, 3)
        }
      } finally {
        app.unmount()
      }
    },
  )
}

test('项目名称支持长按且不再展示手柄；项目和会话菜单使用图标，置顶与相邻移动提交正确位置', async () => {
  const groups = reactive(
    Array.from({ length: 3 }, (_, index): ProjectGroup => ({
      id: 'p' + index,
      name: '项目' + index,
      path: 'D:/p' + index,
      threads: [
        {
          id: 't' + index,
          projectId: 'p' + index,
          name: '会话',
          turns: [],
          updatedAt: 0,
          desktopAvailable:
            index === 0 ? true : index === 1 ? false : undefined,
        },
      ],
      nextCursor: null,
      loading: false,
      loaded: true,
      collapsed: false,
      error: '',
    })),
  )
  const state = reactive({
    refreshing: false,
    connected: true,
    busy: false,
    desktopHistoryAvailable: true,
    fetchingDesktopThreadId: '',
  })
  const reordered: string[][] = []
  const toggled: string[] = []
  const selected: string[][] = []
  const managed: string[][] = []
  const fetched: string[] = []
  const component = compileSidebarComponent(
    new URL(
      '../src/pages/workspace/components/sidebar/ProjectSidebar.vue',
      import.meta.url,
    ),
    {
      '@/components/AppIcon.vue': {
        props: ['name'],
        setup: (props: { name: string }) => () =>
          h('icon', { name: props.name }),
      },
      '@/components/RefreshButton.vue': { render: () => null },
      '@/components/MotionPresence.vue': {
        props: ['visible'],
        setup:
          (
            props: { visible: boolean },
            { slots }: { slots: { default?: () => unknown } },
          ) =>
          () =>
            props.visible ? h('view', null, slots.default?.()) : null,
      },
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        ...state,
        groups,
        currentThreadId: '',
        currentProjectId: '',
        busy: state.busy,
        manuallyRefreshing: false,
        reordering: false,
        status: 'connected',
        error: '',
        onReorder: (source: string, target: string) =>
          reordered.push([source, target]),
        onToggle: (id: string) => toggled.push(id),
        onSelect: (projectId: string, threadId: string) =>
          selected.push([projectId, threadId]),
        onFetchDesktop: (thread: { id: string }) => fetched.push(thread.id),
        onManage: (thread: { id: string }, action: string) =>
          managed.push([thread.id, action]),
      }),
  })

  app.mount(root)

  try {
    assert.equal(nodes(root, 'thread-desktop-marker').length, 1)

    assert.equal(nodes(root, 'project-grip').length, 0)

    assert.equal(nodes(root, 'project-name').length, 3)

    assert.equal(
      typeof nodes(root, 'project-name')[0].props.onTouchstart,
      'function',
    )

    ;(nodes(root, 'project-toggle')[0].props.onClick as () => void)()

    assert.deepEqual(toggled, ['p0'])

    ;(nodes(root, 'project-more')[2].props.onClick as (event: unknown) => void)(
      { stopPropagation: () => {} },
    )

    await nextTick()
    const actions = nodes(root, 'project-actions')[0]
    const buttons = actions.children.filter((child) => child.type === 'button')

    assert.deepEqual(
      buttons.map((button) => find(button, 'icon')?.props.name),
      ['edit', 'pin', 'arrow-up', 'arrow-down', 'trash'],
    )

    assert.ok(
      buttons.every((button) => button.props['aria-label'] && !button.text),
    )

    assert.equal(buttons[3].props.disabled, true)

    ;(buttons[1].props.onClick as () => void)()

    assert.deepEqual(reordered, [['p2', 'p0']])

    ;(nodes(root, 'project-more')[1].props.onClick as (event: unknown) => void)(
      { stopPropagation: () => {} },
    )

    await nextTick()
    const middle = nodes(root, 'project-actions')[0]

    ;(
      find(middle, (item) => item.props['aria-label'] === '下移项目')!.props
        .onClick as () => void
    )()

    assert.deepEqual(reordered.at(-1), ['p1', 'p2'])

    ;(nodes(root, 'project-more')[0].props.onClick as (event: unknown) => void)(
      { stopPropagation: () => {} },
    )

    await nextTick()
    const first = nodes(root, 'project-actions')[0]

    assert.equal(
      find(first, (item) => item.props['aria-label'] === '置顶项目')!.props
        .disabled,
      true,
    )

    assert.equal(
      find(first, (item) => item.props['aria-label'] === '上移项目')!.props
        .disabled,
      true,
    )

    ;(nodes(root, 'thread-more')[0].props.onClick as (event: unknown) => void)({
      stopPropagation: () => {},
    })

    await nextTick()
    let threadActions = nodes(root, 'thread-actions')[0]

    assert.deepEqual(
      threadActions.children
        .filter((child) => child.type === 'button')
        .map((button) => find(button, 'icon')?.props.name),
      ['edit', 'archive', 'refresh', 'download', 'attachment'],
    )

    for (const [label, action] of [
      ['重命名会话', 'rename'],
      ['归档会话', 'archive'],
    ]) {
      const manageSelectedThread = find(
        root,
        (item) => item.props['aria-label'] === label,
      )!.props.onClick as () => void

      manageSelectedThread()

      await nextTick()

      assert.deepEqual(managed.at(-1), ['t0', action])

      assert.deepEqual(selected, [], '管理其他会话不触发会话切换')

      const reopenMenu = nodes(root, 'thread-more')[0].props.onClick as (
        event: unknown,
      ) => void

      reopenMenu({ stopPropagation: () => {} })

      await nextTick()
    }

    const selectCurrentThread = nodes(root, 'thread-button')[0].props
      .onClick as () => void

    selectCurrentThread()

    assert.deepEqual(selected, [['p0', 't0']])

    await nextTick()

    assert.equal(nodes(root, 'thread-actions').length, 0)

    ;(nodes(root, 'thread-more')[0].props.onClick as (event: unknown) => void)({
      stopPropagation: () => {},
    })

    await nextTick()

    threadActions = nodes(root, 'thread-actions')[0]

    assert.deepEqual(fetched, [])

    const fetchButton = find(
      threadActions,
      (item) => item.props['aria-label'] === '获取桌面会话',
    )!

    ;(fetchButton.props.onClick as () => void)()

    assert.deepEqual(fetched, ['t0'])

    state.fetchingDesktopThreadId = 't0'

    await nextTick()

    assert.equal(fetchButton.props.disabled, true)

    ;(fetchButton.props.onClick as () => void)()

    assert.deepEqual(fetched, ['t0'])

    groups[0].threads[0].running = true

    state.fetchingDesktopThreadId = ''

    await nextTick()

    assert.equal(fetchButton.props.disabled, true)

    ;(fetchButton.props.onClick as () => void)()

    assert.deepEqual(fetched, ['t0'])

    groups[0].threads[0].running = false

    groups[0].threads[0].desktopAvailable = false

    await nextTick()

    assert.equal(nodes(root, 'thread-desktop-marker').length, 0)

    assert.equal(
      find(
        threadActions,
        (item) => item.props['aria-label'] === '获取桌面会话',
      ),
      undefined,
    )

    ;(fetchButton.props.onClick as () => void)()

    assert.deepEqual(fetched, ['t0'])

    groups[0].threads[0].desktopAvailable = true

    for (const index of [1, 2]) {
      const openMenu = nodes(root, 'thread-more')[index].props.onClick as (
        event: unknown,
      ) => void

      openMenu({
        stopPropagation: () => {},
      })

      await nextTick()

      assert.deepEqual(
        nodes(root, 'thread-actions')[0]
          .children.filter((child) => child.type === 'button')
          .map((button) => find(button, 'icon')?.props.name),
        ['edit', 'archive', 'download', 'attachment'],
      )
    }

    const openDesktopMenu = nodes(root, 'thread-more')[0].props.onClick as (
      event: unknown,
    ) => void

    openDesktopMenu({
      stopPropagation: () => {},
    })

    await nextTick()

    assert.ok(find(root, (item) => item.props['aria-label'] === '获取桌面会话'))

    state.desktopHistoryAvailable = false

    await nextTick()

    assert.equal(nodes(root, 'thread-desktop-marker').length, 0)

    assert.equal(
      find(root, (item) => item.props['aria-label'] === '获取桌面会话'),
      undefined,
    )

    state.refreshing = true

    await nextTick()
    const count = reordered.length

    ;(
      find(first, (item) => item.props['aria-label'] === '下移项目')!.props
        .onClick as () => void
    )()

    assert.equal(reordered.length, count)
  } finally {
    app.unmount()
  }
})

test('有聊天和小R工作目录时，项目按侧栏所见顺序移动并在刷新后保留', async (context) => {
  setActivePinia(createPinia())

  context.after(() => message.close())
  const projects = useProjectStore()
  const management = useProjectManagement(projects, {
    disabled: () => false,
    removed: () => {},
  })
  let savedIds = ['general-chat', 'first', 'second', 'third']
  let rejectReorder = false

  context.mock.method(transport, 'request', async (action, payload) => {
    if (action === 'project.list') {
      return [...savedIds.map((id) => ({ id, name: id })), assistantWorkProject]
    }

    assert.equal(action, 'project.reorder')
    const { ids } = payload as { ids: string[] }

    if (
      rejectReorder ||
      ids.length !== savedIds.length ||
      savedIds.some((id) => !ids.includes(id))
    ) {
      throw new Error('项目顺序已变化，请刷新后再调整')
    }

    savedIds = [...ids]

    return savedIds.map((id) => ({ id, name: id }))
  })

  await projects.refresh()
  const workspace = projects.assistantWorkspaceGroup
  const component = compileSidebarComponent(
    new URL(
      '../src/pages/workspace/components/sidebar/ProjectSidebar.vue',
      import.meta.url,
    ),
    { '@/components/MotionPresence.vue': 'view' },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        groups: projects.projectGroups,
        assistantWorkspace: projects.assistantWorkspaceGroup,
        currentThreadId: '',
        currentProjectId: '',
        connected: true,
        busy: false,
        refreshing: projects.refreshing,
        manuallyRefreshing: false,
        reordering: management.reordering.value,
        status: 'connected',
        error: projects.error,
        onReorder: management.move,
      }),
  })
  const projectButtons = () => nodes(root, 'project-more')
  const displayedProjects = () =>
    nodes(root, 'sortable-project-heading').map(
      (heading) => heading.props['data-project-id'],
    )

  /** 打开指定项目的操作菜单。
   * @param id 项目名称。
   */
  async function openMenu(id: string) {
    const button = projectButtons().find(
      (item) => item.props['aria-label'] === '管理项目：' + id,
    )!

    ;(button.props.onClick as (event: unknown) => void)({
      stopPropagation: () => {},
    })

    await nextTick()
  }

  /** 查找菜单动作。
   * @param label 按钮的无障碍标签。
   */
  function actionButton(label: string) {
    return find(root, (item) => item.props['aria-label'] === label)!
  }

  /** 点击项目排序动作并等待请求结束。
   * @param label 要执行的动作标签。
   */
  async function move(label: string) {
    const button = actionButton(label)

    assert.equal(button.props.disabled, false)

    ;(button.props.onClick as () => void)()

    await new Promise<void>((resolve) => setImmediate(resolve))
  }

  app.mount(root)

  try {
    await openMenu('second')

    await move('下移项目')

    assert.equal(projects.error, '')

    assert.deepEqual(savedIds, ['general-chat', 'first', 'third', 'second'])

    assert.deepEqual(displayedProjects(), ['first', 'third', 'second'])

    await openMenu('second')

    assert.equal(actionButton('下移项目').props.disabled, true)

    rejectReorder = true

    await move('上移项目')

    assert.equal(projects.error, '项目顺序已变化，请刷新后再调整')

    assert.deepEqual(displayedProjects(), ['first', 'third', 'second'])

    rejectReorder = false

    await openMenu('second')

    await move('上移项目')

    await projects.refresh()

    assert.equal(projects.error, '')

    assert.deepEqual(savedIds, ['general-chat', 'first', 'second', 'third'])

    assert.deepEqual(displayedProjects(), ['first', 'second', 'third'])

    assert.ok(workspace)

    assert.equal(projects.assistantWorkspaceGroup, workspace)

    await openMenu('first')

    assert.equal(actionButton('上移项目').props.disabled, true)

    assert.equal(actionButton('置顶项目').props.disabled, true)
  } finally {
    app.unmount()
  }
})

for (const platform of ['app', 'h5'] as const) {
  test(
    platform +
      ' 会话右侧弹层导出 MD 或附件，不打开或切换会话，导出中防止重复点击',
    async () => {
      const thread = {
        id: 't',
        projectId: 'p',
        name: '会话',
        updatedAt: 0,
        turns: [],
      }
      const state = reactive({ exportingThreadId: '' })
      const exported: unknown[][] = []
      const selected: unknown[][] = []
      const component = compileSidebarComponent(
        new URL(
          '../src/pages/workspace/components/sidebar/ProjectSidebar.vue',
          import.meta.url,
        ),
        {
          '@/components/AppIcon.vue': { render: () => null },
          '@/components/MotionPresence.vue': {
            props: ['visible'],
            setup:
              (
                props: { visible: boolean },
                { slots }: { slots: { default?: () => unknown } },
              ) =>
              () =>
                props.visible ? h('view', slots.default?.()) : null,
          },
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            groups: [
              {
                id: 'p',
                name: '项目',
                path: '/p',
                threads: [thread],
                loaded: true,
                loading: false,
                collapsed: false,
                nextCursor: null,
                error: '',
              },
            ],
            currentThreadId: '',
            currentProjectId: 'p',
            connected: true,
            busy: false,
            refreshing: false,
            manuallyRefreshing: false,
            reordering: false,
            status: 'connected',
            error: '',
            exportingThreadId: state.exportingThreadId,
            onExportThread: (value: unknown, attachments: boolean) =>
              exported.push([value, attachments]),
            onSelect: (...args: unknown[]) => selected.push(args),
          }),
      })

      app.mount(root)

      try {
        for (const [name, attachments] of [
          ['导出会话（MD）', false],
          ['导出含附件（ZIP）', true],
        ] as const) {
          const openMenu = nodes(root, 'thread-more')[0].props.onClick as (
            event: unknown,
          ) => void

          openMenu({ stopPropagation: () => {} })

          await nextTick()

          const menu = nodes(root, 'thread-actions')[0]

          assert.equal(menu.props.role, 'menu')

          assert.equal(
            (menu.props.style as { position: string }).position,
            'fixed',
          )

          assert.equal(
            nodes(nodes(root, 'thread-row')[0], 'thread-actions').length,
            0,
          )

          const button = find(
            menu,
            (element) =>
              element.type === 'button' &&
              element.children.some((child) => child.text === name),
          )!

          assert.ok(button)

          ;(button.props.onClick as () => void)()

          await nextTick()

          assert.equal(exported.at(-1)![1], attachments)

          assert.equal(nodes(root, 'thread-actions').length, 0)
        }

        assert.deepEqual(selected, [])

        state.exportingThreadId = 't'

        await nextTick()

        ;(
          nodes(root, 'thread-more')[0].props.onClick as (
            event: unknown,
          ) => void
        )({ stopPropagation: () => {} })

        await nextTick()

        const disabled = nodes(root, 'thread-actions')[0]
          .children.filter((element) => element.type === 'button')
          .slice(-2)

        assert.ok(disabled.every((button) => button.props.disabled))

        ;(disabled[0].props.onClick as () => void)()

        assert.equal(exported.length, 2)
      } finally {
        app.unmount()
      }
    },
  )
}
