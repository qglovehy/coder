import { compileSidebarComponent } from './helpers/sidebarRenderer'
import assert from 'node:assert/strict'
import test from 'node:test'
import { resizeX, resizedWidth } from '../src/services/sidebarResize'
import { h, nextTick, ref } from 'vue'
import type { ProjectGroup } from '../src/store/project'
import { find, node, renderer } from './helpers/componentRenderer'

test('小R栏提示运行中，历史会话分别显示并清除各自的状态', async () => {
  const sessions = ref([
    ...Array.from({ length: 5 }, (_, index) => ({
      id: 'finished-' + index,
      title: '已结束 ' + (index + 1),
      running: false,
    })),
    { id: 'running', title: '正在做的任务', running: true },
    { id: 'another', title: '同时运行的任务', running: true },
  ])
  const opened: (string | undefined)[] = []
  let loads = 0
  const component = compileSidebarComponent(
    new URL(
      '../src/pages/workspace/components/sidebar/ProjectSidebar.vue',
      import.meta.url,
    ),
    { '@/components/MotionPresence.vue': { render: () => null } },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        groups: [],
        assistantSessions: sessions.value,
        assistantRunningSessionId: sessions.value.find((item) => item.running)
          ?.id,
        currentThreadId: '',
        currentProjectId: '',
        connected: true,
        busy: false,
        refreshing: false,
        manuallyRefreshing: false,
        reordering: false,
        status: 'connected',
        error: '',
        onLoadAssistantHistory: () => loads++,
        onSelectAssistant: (id?: string) => opened.push(id),
      }),
  })

  app.mount(root)

  try {
    const history = find(
      root,
      (element) => element.props['aria-controls'] === 'assistant-session-list',
    )!
    const badge = (element: typeof root) =>
      find(element, (child) => child.props['aria-label'] === '运行中')
    const entry = () =>
      find(root, (element) =>
        String(element.props.class).includes('assistant-entry text-button'),
      )!

    assert.equal(history.props['aria-expanded'], false)

    assert.ok(badge(entry()))

    assert.equal(badge(history), undefined)

    ;(entry().props.onClick as () => void)()

    assert.deepEqual(opened, ['running'])

    ;(history.props.onClick as () => void)()

    await nextTick()

    assert.equal(history.props['aria-expanded'], true)

    assert.equal(loads, 1)

    const row = (title: string) =>
      find(root, (element) => element.props.title === title)
    const finished = find(
      root,
      (element) => element.props.title === '已结束 1',
    )!

    assert.ok(badge(row('正在做的任务')!))

    assert.ok(badge(row('同时运行的任务')!))

    assert.equal(badge(finished), undefined)

    ;(row('同时运行的任务')!.props.onClick as () => void)()

    assert.deepEqual(opened, ['running', 'another'])

    sessions.value[5].running = false

    await nextTick()

    assert.equal(row('正在做的任务'), undefined)

    assert.ok(badge(row('同时运行的任务')!))

    assert.ok(badge(entry()))

    ;(entry().props.onClick as () => void)()

    assert.deepEqual(opened, ['running', 'another', 'another'])

    sessions.value[6].running = false

    await nextTick()

    assert.equal(badge(entry()), undefined)

    ;(entry().props.onClick as () => void)()

    assert.deepEqual(opened, ['running', 'another', 'another', undefined])

    assert.equal(
      badge(
        find(root, (element) => element.props.id === 'assistant-session-list')!,
      ),
      undefined,
    )
  } finally {
    app.unmount()
  }
})

test('工作目录跟随助手显示名称，并继续打开原来的目录', async () => {
  const assistantName = ref('星星助手')
  const toggled: string[] = []
  const component = compileSidebarComponent(
    new URL(
      '../src/pages/workspace/components/sidebar/ProjectSidebar.vue',
      import.meta.url,
    ),
    { '@/components/MotionPresence.vue': { render: () => null } },
  )
  const root = node('root')
  const workspace = {
    id: 'assistant-workspace',
    name: '小R工作目录',
    collapsed: true,
    threads: [],
    loading: false,
    loaded: true,
    nextCursor: null,
    error: '',
  } satisfies ProjectGroup
  const app = renderer().createApp({
    render: () =>
      h(component, {
        groups: [],
        assistantName: assistantName.value,
        assistantWorkspace: workspace,
        currentThreadId: '',
        currentProjectId: '',
        connected: true,
        busy: false,
        refreshing: false,
        manuallyRefreshing: false,
        reordering: false,
        status: 'connected',
        error: '',
        onToggle: (id: string) => toggled.push(id),
      }),
  })

  app.mount(root)

  try {
    const entry = find(
      root,
      (element) =>
        element.props['aria-controls'] === 'assistant-workspace-sessions',
    )!
    const label = find(entry, (element) =>
      String(element.props.class).includes('project-name'),
    )!

    assert.equal(label.text, '星星助手工作目录')

    assistantName.value = '项目搭档'

    await nextTick()

    assert.equal(label.text, '项目搭档工作目录')

    assistantName.value = ''

    await nextTick()

    assert.equal(label.text, '小R同学工作目录')

    ;(entry.props.onClick as () => void)()

    assert.deepEqual(toggled, ['assistant-workspace'])
  } finally {
    app.unmount()
  }
})

for (const platform of ['h5', 'app'] as const) {
  test(`${platform} 侧栏移除添加项目图标，保留刷新及收起或关闭操作`, async () => {
    const compact = ref(false)
    const actions: string[] = []
    const component = compileSidebarComponent(
      new URL(
        '../src/pages/workspace/components/sidebar/ProjectSidebar.vue',
        import.meta.url,
      ),
      { '@/components/MotionPresence.vue': { render: () => null } },
      {},
      platform,
    )
    const root = node('root')
    const app = renderer().createApp({
      render: () =>
        h(component, {
          groups: [],
          compact: compact.value,
          currentThreadId: '',
          currentProjectId: '',
          connected: true,
          busy: false,
          refreshing: false,
          manuallyRefreshing: false,
          reordering: false,
          status: 'connected',
          error: '',
          onRefresh: () => actions.push('refresh'),
          onCollapse: () => actions.push('collapse'),
          onClose: () => actions.push('close'),
        }),
    })

    app.mount(root)

    try {
      for (const isCompact of [false, true]) {
        compact.value = isCompact

        await nextTick()

        assert.equal(
          find(root, (element) => element.props['aria-label'] === '添加项目'),
          undefined,
        )

        const refresh = find(
          root,
          (element) => element.props['aria-label'] === '刷新项目会话',
        )!
        const toggle = find(
          root,
          (element) =>
            element.props['aria-label'] ===
            (isCompact ? '关闭项目侧栏' : '收起项目侧栏'),
        )!

        assert.equal(refresh.props.disabled, false)

        ;(refresh.props.onClick as () => void)()

        ;(toggle.props.onClick as (event: unknown) => void)({
          stopPropagation: () => {},
        })
      }

      assert.deepEqual(actions, ['refresh', 'collapse', 'refresh', 'close'])
    } finally {
      app.unmount()
    }
  })

  test(`${platform} 初始化时侧栏显示 loading，不显示错误或空项目提示，真正失败仍可重试`, async () => {
    const loading = ref(true)
    let retries = 0
    const component = compileSidebarComponent(
      new URL(
        '../src/pages/workspace/components/sidebar/ProjectSidebar.vue',
        import.meta.url,
      ),
      { '@/components/MotionPresence.vue': { render: () => null } },
      {},
      platform,
    )
    const root = node('root')
    const app = renderer().createApp({
      render: () =>
        h(component, {
          groups: [],
          currentThreadId: '',
          currentProjectId: '',
          connected: true,
          loading: loading.value,
          busy: false,
          refreshing: false,
          manuallyRefreshing: false,
          reordering: false,
          status: 'connected',
          error: '项目目录不可读',
          onRefresh: () => retries++,
        }),
    })

    app.mount(root)

    try {
      assert.ok(
        find(root, (element) => element.props.class === 'sidebar-loading'),
      )

      assert.ok(find(root, (element) => element.text === '正在加载项目…'))

      assert.equal(
        find(root, (element) =>
          String(element.props.class).includes('project-error'),
        ),
        undefined,
      )

      const scroll = find(root, (element) =>
        String(element.props.class).includes('project-scroll'),
      )!

      assert.equal(scroll.style.display, 'none')

      assert.equal(
        find(root, (element) => element.props['aria-label'] === '刷新项目会话')!
          .props.disabled,
        true,
      )

      loading.value = false

      await nextTick()

      assert.equal(
        find(root, (element) => element.props.class === 'sidebar-loading'),
        undefined,
      )

      const error = find(root, (element) =>
        String(element.props.class).includes('project-error'),
      )!

      assert.ok(error)

      ;(error.props.onClick as () => void)()

      assert.equal(retries, 1)
    } finally {
      app.unmount()
    }
  })
}

test('收起项目显示组内执行图标，开关文件夹表示展开状态，全部结束后图标消失', async () => {
  const groups = ref([
    {
      id: 'project',
      name: '项目',
      path: 'D:/project',
      collapsed: true,
      threads: [
        {
          id: 'running',
          projectId: 'project',
          name: '正在工作',
          running: true,
          turns: [],
          updatedAt: 0,
        },
        {
          id: 'idle',
          projectId: 'project',
          name: '闲置',
          running: false,
          turns: [],
          updatedAt: 0,
        },
      ],
      loading: false,
      loaded: true,
      nextCursor: null,
      error: '',
    },
  ] as ProjectGroup[])
  const component = compileSidebarComponent(
    new URL(
      '../src/pages/workspace/components/sidebar/ProjectSidebar.vue',
      import.meta.url,
    ),
    {
      '../../../../components/AppIcon.vue': {
        props: { name: String },
        setup: (props: { name: string }) => () =>
          h('icon', { name: props.name }),
      },
      '../../../../components/AppInput.vue': {
        emits: ['update:modelValue'],
        setup:
          (
            _props: unknown,
            { emit }: { emit: (event: string, value: string) => void },
          ) =>
          () =>
            h('input', { onInput: () => emit('update:modelValue', '闲置') }),
      },
      '../../../../components/MotionPresence.vue': { render: () => null },
      '../../../../components/RefreshButton.vue': { render: () => null },
      '../../../../composables/useProjectDrag': {
        useProjectDrag: () => ({
          dragging: ref(''),
          target: ref(''),
          cancel: () => {},
          consumeClick: () => false,
        }),
      },
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        groups: groups.value,
        currentThreadId: '',
        currentProjectId: '',
        connected: true,
        busy: false,
        refreshing: false,
        manuallyRefreshing: false,
        reordering: false,
        status: 'connected',
        error: '',
      }),
  })
  const spinner = () =>
    find(root, (element) =>
      String(element.props.class).includes('project-running'),
    )

  app.mount(root)

  try {
    assert.ok(spinner())

    assert.equal(find(root, 'input'), undefined)

    assert.ok(find(root, (element) => element.props.name === 'folder'))

    groups.value[0].collapsed = false

    await nextTick()

    assert.equal(spinner(), undefined)

    assert.ok(find(root, (element) => element.props.name === 'folder-open'))

    groups.value[0].collapsed = true

    groups.value[0].threads[0].running = false

    await nextTick()

    assert.equal(spinner(), undefined)
  } finally {
    app.unmount()
  }
})

test('侧栏指针与触摸使用真实起点，可从最大宽度向左拖，缺失坐标不变成零', () => {
  assert.equal(resizeX({ clientX: 420 }), 420)

  assert.equal(resizeX({ touches: [{ clientX: 216 }] }), 216)

  assert.equal(resizeX({ detail: { x: 300 } }), 300)

  assert.equal(resizeX({}), undefined)

  assert.equal(resizeX({ clientX: NaN }), undefined)

  assert.equal(resizedWidth(420, 420, 280, 420), 280)

  assert.equal(resizedWidth(216, 216, 700, 340), 340)

  assert.equal(resizedWidth(256, 256, 0, 420), 180)
})

test('自动刷新保留会话且不显示加载提示，手动刷新按钮显示加载状态', async () => {
  const refreshing = ref(true)
  const manuallyRefreshing = ref(false)
  const group = {
    id: 'project',
    name: '项目',
    path: 'D:/project',
    collapsed: false,
    threads: [
      {
        id: 'thread',
        projectId: 'project',
        name: '保留的会话',
        turns: [],
        updatedAt: 0,
      },
    ],
    loading: true,
    loaded: true,
    nextCursor: null,
    error: '',
  } satisfies ProjectGroup
  const component = compileSidebarComponent(
    new URL(
      '../src/pages/workspace/components/sidebar/ProjectSidebar.vue',
      import.meta.url,
    ),
    { '@/components/MotionPresence.vue': { render: () => null } },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        groups: [group],
        currentThreadId: '',
        currentProjectId: '',
        connected: true,
        loading: manuallyRefreshing.value,
        busy: false,
        refreshing: refreshing.value,
        manuallyRefreshing: manuallyRefreshing.value,
        reordering: false,
        status: 'connected',
        error: '',
      }),
  })

  app.mount(root)

  try {
    assert.ok(find(root, (element) => element.text === '保留的会话'))

    assert.equal(
      find(root, (element) => element.text === '正在加载…'),
      undefined,
    )

    assert.equal(
      find(root, (element) => element.props.class === 'sidebar-loading'),
      undefined,
    )

    assert.equal(
      find(root, (element) => element.props['aria-label'] === '刷新项目会话')!
        .props['aria-busy'],
      false,
    )

    manuallyRefreshing.value = true

    await nextTick()

    assert.equal(
      find(root, (element) => element.props['aria-label'] === '刷新项目会话')!
        .props['aria-busy'],
      true,
    )

    manuallyRefreshing.value = false

    refreshing.value = false

    await nextTick()

    assert.ok(find(root, (element) => element.text === '保留的会话'))

    assert.equal(
      find(root, (element) => element.props.class === 'sidebar-loading'),
      undefined,
    )
  } finally {
    app.unmount()
  }
})
