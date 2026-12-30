import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { h, nextTick, ref } from 'vue'
import { useOmniDockOrder } from '../src/pages/workspace/omni/useOmniDockOrder'
import {
  buildFeaturePromptGroups,
  featurePromptGroups,
} from '../src/pages/workspace/omni/featurePrompts'
import {
  workspaceFeaturesFor,
  workspaceManagementVersion,
} from '../../../packages/feature-catalog/src/workspace'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

/** 挂载实际 App 底栏，模拟跨端尺寸和设备本地存储。
 * @param context 测试计时器与清理入口。
 * @param delayed 是否延迟返回尺寸。
 * @param stored 已有顺序。
 * @param storedCollapse 已有收起偏好。
 * @param platform 条件编译平台。
 */
function fixture(
  context: TestContext,
  delayed = false,
  stored = '',
  storedCollapse = '',
  platform: 'app' | 'h5' = 'app',
) {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'uni')
  const writes: string[] = []
  const events: string[] = []
  const runningCount = ref(0)
  const allProgressCompleted = ref(false)
  const percentage = ref<number | null>(null)
  const effort = ref('')
  const fast = ref(false)
  const knowledgeScopeEnabled = ref(false)
  const modelLoading = ref(false)
  const compactAvailable = ref(true)
  const canCompact = ref(true)
  const compacting = ref(false)
  const compactHint = ref('')
  const panel = ref<string | null>(null)
  let finishQuery: (() => void) | undefined
  let failStorage = false
  let invalidGeometry = false
  let order!: ReturnType<typeof useOmniDockOrder>
  const query = {
    in: () => query,
    selectAll: () => query,
    boundingClientRect: (callback: (rects: unknown[]) => void) => {
      finishQuery = () =>
        callback(
          invalidGeometry
            ? []
            : order.visibleOrder.value.map((_, i) => ({
                left: i * 40,
                width: 40,
              })),
        )

      return query
    },
    exec: () => {
      if (!delayed) {
        finishQuery?.()
      }
    },
  }

  Object.defineProperty(globalThis, 'uni', {
    configurable: true,
    value: {
      getStorageSync: (key: string) =>
        key === 'coder:workspace-omni-dock-collapse:v1'
          ? storedCollapse
          : stored,
      setStorageSync: (_key: string, value: string) => {
        if (failStorage) {
          throw new Error('storage unavailable')
        }

        writes.push(value)
      },
      createSelectorQuery: () => query,
    },
  })
  const component = compileComponent(
    new URL('../src/pages/workspace/omni/OmniDock.vue', import.meta.url),
    {
      './useOmniDockOrder': {
        useOmniDockOrder: (defaults: string[], narrow: () => boolean) => {
          order = useOmniDockOrder(defaults, narrow)

          return order
        },
      },
      '@/components/AppIcon.vue': { render: () => h('icon') },
      '../components/assistant/AssistantMark.vue': {
        render: () => h('avatar'),
      },
      '../components/connection/CliSwitcher.vue': {
        render: () => h('switcher'),
      },
      '../components/composer/ContextUsageIcon.vue': {
        props: { arc: Boolean },
        setup: (props: { arc: boolean }) => () =>
          h('context', { arc: props.arc }),
      },
      '@/composables/useOutsideDismiss': { useOutsideDismiss: () => {} },
      '@/composables/usePopoverPosition': {
        usePopoverPosition: () => ({
          style: ref({}),
          update: async () => {},
        }),
      },
      '@/services/contextUsage': {
        describeContextUsage: () => ({
          usedTokens: percentage.value === null ? null : 12,
          percentage: percentage.value,
          summary: '12 / 100',
        }),
      },
      '@/services/cliProfiles': { cliConnectionIcon: () => 'codex' },
    },
    { document: { querySelector: () => null } },
    platform,
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        projects: [],
        projectsLoading: false,
        assistantName: '小R',
        assistantDirectory: { id: 'assistant', avatar: '' },
        directory: '',
        directoryName: '',
        inThread: false,
        projectDisabled: false,
        projectChanging: false,
        newDisabled: false,
        newChatDisabled: false,
        showNewAssistant: false,
        newAssistantDisabled: false,
        toolsDisabled: false,
        mcpDisabled: false,
        knowledgeOpen: false,
        knowledgeScopeEnabled: knowledgeScopeEnabled.value,
        speechDisabled: false,
        listening: false,
        connected: true,
        provider: 'codex',
        modelLoading: modelLoading.value,
        effort: effort.value,
        effortLevels: ['low', 'medium', 'high'],
        fast: fast.value,
        dormant: false,
        providers: ['codex'],
        connections: [],
        authentication: {},
        busyProviders: [],
        logoutProviders: [],
        canSwitch: true,
        canConfigure: true,
        runningCount: runningCount.value,
        allProgressCompleted: allProgressCompleted.value,
        progressOpen: false,
        historyOpen: false,
        featuresOpen: false,
        panelPins: { progress: false, history: false },
        context: null,
        compacting: compacting.value,
        compactAvailable: compactAvailable.value,
        canCompact: canCompact.value,
        compactHint: compactHint.value,
        modelValue: panel.value,
        'onUpdate:modelValue': (value: string | null) => {
          panel.value = value
        },
        onNew: () => events.push('new'),
        onSettings: () => events.push('settings'),
        onCompact: () => events.push('compact'),
        onMcp: () => events.push('mcp'),
        onSchedules: () => events.push('schedules'),
        onPinFloatingPanel: () => events.push('pin'),
        onOpenFloatingPanel: () => events.push('panel'),
      }),
  })

  app.mount(root)

  context.after(() => {
    app.unmount()

    if (previous) {
      Object.defineProperty(globalThis, 'uni', previous)
    } else {
      Reflect.deleteProperty(globalThis, 'uni')
    }
  })
  const rail = find(root, (item) => item.props.role === 'group')!
  const button = find(root, (item) => item.props['aria-label'] === '新对话')!

  return {
    order,
    writes,
    events,
    app,
    root,
    runningCount,
    allProgressCompleted,
    percentage,
    effort,
    fast,
    knowledgeScopeEnabled,
    modelLoading,
    panel,
    compactAvailable,
    canCompact,
    compacting,
    compactHint,
    start: (event = touch(20)) =>
      (button.props.onTouchstart as (event: unknown) => void)(event),
    move: (event: unknown) =>
      (rail.props.onTouchmove as (event: unknown) => void)(event),
    end: () => (rail.props.onTouchend as () => void)(),
    cancel: () => (rail.props.onTouchcancel as () => void)(),
    click: () =>
      (button.props.onClick as (event: unknown) => void)({ detail: 0 }),
    finishQuery: () => finishQuery?.(),
    invalidGeometry: () => {
      invalidGeometry = true
    },
    failStorage: () => {
      failStorage = true
    },
  }
}

for (const platform of ['h5', 'app'] as const) {
  test(`${platform} 会话设置右键压缩与已有入口共用事件，收起后也可使用且不改变收起偏好`, async (t) => {
    const f = fixture(t, false, '', '', platform)
    const compactButton = () =>
      find(f.root, (item) =>
        String(item.props.class).includes('omni-dock-compact'),
      )

    for (const collapsed of [false, true]) {
      if (collapsed) {
        f.order.setCollapse('more', 'fixed')

        await nextTick()
        const overflow = find(
          f.root,
          (item) => item.props['aria-label'] === '收起的功能',
        )!

        ;(overflow.props.onClick as (event: unknown) => void)({ detail: 0 })

        await nextTick()
      }

      const trigger = find(f.root, (item) =>
        collapsed
          ? String(item.props.class).includes('omni-dock-overflow-action') &&
            item.children.some((child) => child.text === '会话设置')
          : item.props['aria-label'] === '会话设置',
      )!
      const writes = [...f.writes]

      ;(trigger.props.onContextmenu as (event: unknown) => void)({
        type: 'contextmenu',
        /** 模拟已处理的鼠标右键事件。 */
        preventDefault() {},
      })

      await nextTick()

      assert.ok(compactButton())

      assert.equal(compactButton()!.props.disabled, false)

      ;(compactButton()!.props.onClick as () => void)()

      await nextTick()

      assert.equal(f.panel.value, null)

      assert.equal(compactButton(), undefined)

      assert.deepEqual(f.writes, writes)
    }

    assert.deepEqual(f.events, ['compact', 'compact'])
  })
}

test('快捷压缩随可用状态更新，禁止重复压缩，其他按钮菜单不出现压缩', async (t) => {
  const f = fixture(t)
  const trigger = find(
    f.root,
    (item) => item.props['aria-label'] === '会话设置',
  )!
  const compactButton = () =>
    find(f.root, (item) =>
      String(item.props.class).includes('omni-dock-compact'),
    )

  ;(trigger.props.onKeydown as (event: unknown) => void)({
    type: 'keydown',
    key: 'F10',
    shiftKey: true,
    /** 模拟已处理的键盘菜单事件。 */
    preventDefault() {},
  })

  await nextTick()

  for (const hint of [
    '连接电脑后可压缩上下文',
    '压缩上下文已在队列中',
    '此会话为只读，无法压缩上下文',
  ]) {
    f.canCompact.value = false

    f.compactHint.value = hint

    await nextTick()

    assert.equal(compactButton()!.props.disabled, true)

    assert.equal(compactButton()!.props['aria-description'], hint)

    ;(compactButton()!.props.onClick as () => void)()

    assert.deepEqual(f.events, [])
  }

  f.canCompact.value = true

  f.compacting.value = true

  await nextTick()

  assert.equal(compactButton()!.props.disabled, true)

  assert.ok(find(compactButton()!, (item) => item.text === '正在压缩上下文…'))

  ;(compactButton()!.props.onClick as () => void)()

  assert.deepEqual(f.events, [])

  f.compactAvailable.value = false

  await nextTick()

  assert.equal(compactButton(), undefined)

  f.compactAvailable.value = true
  const settings = find(
    f.root,
    (item) => item.props['aria-label'] === '打开设置',
  )!

  ;(settings.props.onContextmenu as (event: unknown) => void)({
    type: 'contextmenu',
    /** 模拟已处理的会话设置右键事件。 */
    preventDefault() {},
  })

  await nextTick()

  assert.equal(compactButton(), undefined)
})

/** 构造 App 单指坐标。
 * @param x 当前水平位置。
 * @param id 手指标识。
 */
function touch(x: number, id = 1) {
  return { touches: [{ clientX: x, clientY: 600, identifier: id }] }
}

test('CLI 加载时底栏与收起菜单显示旋转 SVG，完成后恢复接入图标', async (context) => {
  const { root, modelLoading } = fixture(context)
  const modelButton = () =>
    find(root, (item) => item.props['aria-label'] === '模型与接入')!
  const icon = () => find(modelButton(), (item) => item.type === 'icon')!

  assert.equal(icon().props.name, 'codex')

  modelLoading.value = true

  await nextTick()

  assert.equal(modelButton().props['aria-busy'], true)

  assert.equal(icon().props.name, 'loading')

  assert.equal(icon().props.svg, true)

  assert.match(String(icon().props.class), new RegExp('omni-model-loading'))

  modelLoading.value = false

  await nextTick()

  assert.equal(modelButton().props['aria-busy'], undefined)

  assert.equal(icon().props.name, 'codex')

  assert.doesNotMatch(
    String(icon().props.class),
    new RegExp('omni-model-loading'),
  )
})

test('接入按钮收起后仍显示加载状态，失败结束后恢复图标', async (context) => {
  const { root, modelLoading } = fixture(
    context,
    false,
    '',
    '{"models":"fixed"}',
  )
  const overflow = find(
    root,
    (item) =>
      item.type === 'button' && item.props['aria-label'] === '收起的功能',
  )!

  ;(overflow.props.onClick as (event: unknown) => void)({ detail: 0 })

  modelLoading.value = true

  await nextTick()

  const button = () =>
    find(
      root,
      (item) =>
        String(item.props.class).includes('omni-dock-overflow-action') &&
        item.props['aria-busy'] === true,
    )!

  assert.ok(button())
  const icon = find(button(), (item) => item.type === 'icon')!

  assert.equal(icon.props.name, 'loading')

  assert.equal(icon.props.svg, true)

  assert.match(String(icon.props.class), new RegExp('omni-model-loading'))

  modelLoading.value = false

  await nextTick()

  assert.equal(button(), undefined)

  assert.ok(
    find(root, (item) => item.type === 'icon' && item.props.name === 'codex'),
  )
})

test('功能清单为每项公开操作提供唯一的提示词', () => {
  const entries = featurePromptGroups.flatMap(({ items }) => items)
  const published = workspaceFeaturesFor(workspaceManagementVersion)!

  assert.deepEqual(
    entries.map(({ id }) => id).sort(),
    published.map(({ id }) => id).sort(),
  )

  assert.ok(entries.every(({ prompt }) => prompt.trim() !== ''))

  assert.equal(
    entries.find(({ id }) => id === 'thread.status')?.prompt,
    '查看会话状态',
  )
})

test('新功能只登记定义，即可在抽屉未知分类中展示并生成提示词', () => {
  const [group] = buildFeaturePromptGroups([
    {
      id: 'demo.lookup',
      title: '查询示例',
      purpose: '读取示例内容',
      scenario: '需要查看示例时',
      effect: 'read',
      parameters: {
        code: { type: 'string', description: '示例编号' },
        limit: { type: 'number', description: '返回条数', optional: true },
      },
      example: { code: 'sample-1' },
    },
  ])

  assert.deepEqual(group, {
    name: '其他',
    items: [
      {
        id: 'demo.lookup',
        title: '查询示例',
        purpose: '读取示例内容',
        prompt: '查询示例：【示例编号】\n缺少信息请先问我。',
      },
    ],
  })
})

test('会话进展显示运行数，全部完成待查看时显示圆点', async (t) => {
  const f = fixture(t)
  const indicator = () =>
    find(f.root, (item) => item.props.class === 'omni-progress-indicator')

  assert.equal(indicator(), undefined)

  for (const [count, label] of [
    [1, '1'],
    [9, '9'],
    [10, '10'],
    [99, '99'],
    [100, '99+'],
    [2, '2'],
  ] as const) {
    f.runningCount.value = count

    await nextTick()
    const badge = indicator()

    assert.ok(badge)

    assert.ok(find(badge, (item) => item.text === label))
  }

  f.runningCount.value = 0

  await nextTick()

  assert.equal(indicator(), undefined)

  f.allProgressCompleted.value = true

  await nextTick()
  const badge = indicator()

  assert.ok(badge)

  assert.ok(find(badge, (item) => item.props.class === 'omni-progress-dot'))

  f.allProgressCompleted.value = false

  await nextTick()

  assert.equal(indicator(), undefined)
})

test('App 短按仍执行功能，长按前滑动不排序，不写入顺序', (t) => {
  const f = fixture(t)

  f.start()

  t.mock.timers.tick(200)

  f.end()

  f.click()

  assert.deepEqual(f.events, ['new'])

  f.start()

  f.move(touch(35))

  t.mock.timers.tick(500)

  f.end()

  assert.equal(f.order.drag.value, null)

  assert.deepEqual(f.writes, [])
})

test('App 长按跨多个图标拖动，松手只保存一次且不误触，后续点击恢复', (t) => {
  const f = fixture(t)
  const before = [...f.order.order.value]

  f.start()

  t.mock.timers.tick(450)

  assert.equal(f.order.drag.value?.from, 0)

  f.move(touch(140))

  assert.deepEqual(f.order.order.value, before)

  assert.equal(f.order.drag.value?.to, 3)

  assert.deepEqual(f.order.buttonOffset(1), { translate: '-40px' })

  f.end()

  f.end()

  f.click()

  assert.deepEqual(f.events, [])

  assert.equal(f.writes.length, 1)

  const savedOrder = JSON.parse(f.writes[0]) as string[]

  assert.ok(savedOrder.includes('mcp'))

  assert.deepEqual(
    savedOrder
      .filter((id) => !f.order.collapsedOrder.value.includes(id))
      .slice(0, 4),
    ['directory', 'tools', 'knowledge', 'new'],
  )

  t.mock.timers.tick(601)

  f.click()

  assert.deepEqual(f.events, ['new'])
})

test('App 多指、触摸取消、手指替换均撤销预览，不改保存顺序', (t) => {
  const f = fixture(t)

  for (const stop of [
    () => f.cancel(),
    () => f.move({ touches: [...touch(60).touches, ...touch(80, 2).touches] }),
    () => f.move(touch(60, 2)),
  ]) {
    f.start()

    t.mock.timers.tick(450)

    f.move(touch(100))

    stop()

    f.end()

    assert.equal(f.order.drag.value, null)

    assert.equal(f.writes.length, 0)

    assert.equal(f.order.order.value[0], 'new')
  }
})

test('App 尺寸查询迟到、数据无效、卸载均不产生迟到拖动或保存', (t) => {
  const f = fixture(t, true)

  f.start()

  t.mock.timers.tick(450)

  f.end()

  f.finishQuery()

  assert.equal(f.order.drag.value, null)

  f.start()

  t.mock.timers.tick(450)

  f.invalidGeometry()

  f.finishQuery()

  assert.equal(f.order.drag.value, null)

  f.start()

  f.app.unmount()

  t.mock.timers.tick(500)

  f.finishQuery()

  assert.equal(f.order.drag.value, null)

  assert.equal(f.writes.length, 0)
})

test('App 同位置长按打开菜单，越界拖动限制在首尾，本地存储失败仍可继续操作', async (t) => {
  const f = fixture(t)

  f.start()

  t.mock.timers.tick(450)

  f.end()

  await nextTick()

  assert.equal(f.writes.length, 0)

  assert.ok(
    find(f.root, (item) => item.props['aria-label'] === '新对话按钮菜单'),
  )

  f.start()

  t.mock.timers.tick(450)

  f.move(touch(-1000))

  assert.equal(f.order.drag.value?.to, 0)

  f.move(touch(1000))

  assert.equal(f.order.drag.value?.to, f.order.visibleOrder.value.length - 1)

  f.failStorage()

  f.end()

  assert.equal(f.order.order.value[f.order.order.value.length - 1], 'new')

  assert.equal(f.order.drag.value, null)
})

test('App 重开底栏恢复本机顺序，忽略重复和已移除按钮并补齐新增项', (t) => {
  const f = fixture(t, false, '["settings","new","settings","removed"]')

  assert.deepEqual(f.order.order.value.slice(0, 3), [
    'settings',
    'new',
    'directory',
  ])

  assert.ok(f.order.order.value.includes('features'))

  assert.equal(f.order.visibleOrder.value.length, 11)

  assert.ok(f.order.visibleOrder.value.includes('overflow'))

  assert.deepEqual(f.order.collapsedOrder.value, [
    'mcp',
    'task-schedules',
    'features',
  ])
})

test('底栏同时显示已开启的会话知识库和极速图标', async (t) => {
  const { root, fast, knowledgeScopeEnabled } = fixture(t)
  const moreButton = () =>
    find(root, (item) =>
      String(item.props.class).split(' ').includes('omni-more-trigger'),
    )!
  const withClass = (name: string) =>
    find(moreButton(), (item) =>
      String(item.props.class).split(' ').includes(name),
    )
  const knowledgeIcon = () => withClass('omni-dock-knowledge-icon')
  const fastIcon = () => withClass('omni-dock-fast-icon')

  assert.equal(Boolean(knowledgeIcon()), false)
  assert.equal(Boolean(fastIcon()), false)

  knowledgeScopeEnabled.value = true
  await nextTick()
  assert.ok(knowledgeIcon())
  assert.equal(Boolean(fastIcon()), false)

  fast.value = true
  await nextTick()
  assert.ok(knowledgeIcon())
  assert.ok(fastIcon())

  knowledgeScopeEnabled.value = false
  await nextTick()
  assert.equal(Boolean(knowledgeIcon()), false)
  assert.ok(fastIcon())
})

test('收起按钮只接替已收起功能的运行数、用量边缘线和档位圆点', async (t) => {
  const f = fixture(t)
  const overflow = () =>
    find(f.root, (item) => item.props['aria-label'] === '收起的功能')!
  const withClass = (name: string) =>
    find(overflow(), (item) =>
      String(item.props.class).split(' ').includes(name),
    )

  f.runningCount.value = 4

  f.percentage.value = 12

  f.effort.value = 'medium'

  f.fast.value = true

  await nextTick()

  assert.equal(withClass('omni-progress-count'), undefined)

  assert.equal(withClass('omni-dock-effort-dots'), undefined)

  assert.equal(
    find(overflow(), (item) => item.type === 'context'),
    undefined,
  )

  f.order.setCollapse('progress', 'fixed')

  await nextTick()

  assert.equal(withClass('omni-progress-count')?.text, '4')

  assert.equal(withClass('omni-dock-effort-dots'), undefined)

  f.order.setCollapse('more', 'fixed')

  await nextTick()

  assert.equal(withClass('omni-progress-count')?.text, '4')

  const dots = withClass('omni-dock-effort-dots')?.children.filter((child) =>
    String(child.props.class).split(' ').includes('omni-dock-effort-dot'),
  )

  assert.equal(dots?.length, 3)

  assert.equal(
    find(overflow(), (item) => item.type === 'context')?.props.arc,
    true,
  )

  assert.equal(withClass('omni-dock-fast-icon'), undefined)

  f.runningCount.value = 0

  f.allProgressCompleted.value = true

  await nextTick()

  assert.equal(withClass('omni-progress-count'), undefined)

  assert.ok(withClass('omni-progress-dot'))

  f.order.setCollapse('progress')

  f.order.setCollapse('more')

  await nextTick()

  assert.equal(withClass('omni-progress-count'), undefined)

  assert.equal(withClass('omni-progress-dot'), undefined)

  assert.equal(withClass('omni-dock-effort-dots'), undefined)

  assert.equal(
    find(overflow(), (item) => item.type === 'context'),
    undefined,
  )
})

test('恢复功能清单后保存显式偏好，重新打开仍可显示在底栏', (t) => {
  const f = fixture(t, false, '', '{"features":"visible"}')

  assert.ok(f.order.visibleOrder.value.includes('features'))

  assert.ok(f.order.visibleOrder.value.includes('overflow'))

  f.order.setCollapse('features', 'fixed')

  assert.deepEqual(f.order.collapsedOrder.value, [
    'mcp',
    'task-schedules',
    'features',
  ])

  f.order.setCollapse('features')

  assert.deepEqual(f.writes, ['{}', '{"features":"visible"}'])
})

test('MCP、定时任务和功能清单默认收起，均能从收起菜单打开', async (t) => {
  const f = fixture(t)

  for (const [label, event] of [
    ['MCP 连接', 'mcp'],
    ['定时任务', 'schedules'],
    ['功能清单', 'panel'],
  ]) {
    const overflow = find(
      f.root,
      (entry) =>
        entry.type === 'button' && entry.props['aria-label'] === '收起的功能',
    )!

    ;(overflow.props.onClick as (event: unknown) => void)({ detail: 0 })

    await nextTick()
    const item = find(
      f.root,
      (entry) =>
        entry.type === 'button' &&
        Boolean(find(entry, (child) => child.text === label)),
    )!

    assert.ok(item, label)

    ;(item.props.onClick as (event: unknown) => void)({ detail: 0 })

    await nextTick()

    assert.equal(f.events.at(-1), event)
  }
})

test('App 从右向左拖动可到首位，慢尺寸查询期间松手也不会误触', (t) => {
  const f = fixture(t, true)

  const last = f.order.visibleOrder.value.length - 1

  f.order.touchStart(last, touch(last * 40 + 20))

  t.mock.timers.tick(450)

  f.finishQuery()

  f.move(touch(20))

  assert.deepEqual(f.order.buttonOffset(0), { translate: '40px' })

  f.end()

  assert.equal(f.order.order.value[0], 'more')

  f.start()

  t.mock.timers.tick(2000)

  f.end()

  f.click()

  f.finishQuery()

  assert.deepEqual(f.events, [])

  assert.equal(f.order.drag.value, null)

  assert.equal(f.writes.length, 1)
})

test('H5 鼠标拖动、普通点击、Esc和失焦取消仍沿用原有行为', (t) => {
  const originals = ['window', 'HTMLElement', 'Element', 'uni'].map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  const writes: string[] = []
  class DockElement extends EventTarget {
    children: DockElement[] = []
    selected: DockElement | null = null
    offsetLeft = 0
    offsetWidth = 40
    captured = -1
    /** 返回当前按下的按钮。 */
    closest() {
      return this.selected
    }
    /** 捕获指针。
     * @param id 指针标识。
     */
    setPointerCapture(id: number) {
      this.captured = id
    }
    /** 判断指针捕获。
     * @param id 指针标识。
     */
    hasPointerCapture(id: number) {
      return this.captured === id
    }
    /** 释放指针捕获。
     * @param id 指针标识。
     */
    releasePointerCapture(id: number) {
      if (this.captured === id) {
        this.captured = -1
      }
    }
  }
  const rail = new DockElement()
  const win = new EventTarget()

  rail.children = [0, 1, 2].map((index) => {
    const item = new DockElement()

    item.offsetLeft = index * 40

    return item
  })

  rail.selected = rail.children[0]

  for (const [key, value] of Object.entries({
    window: win,
    HTMLElement: DockElement,
    Element: DockElement,
    uni: {
      getStorageSync: () => 'invalid json',
      setStorageSync: (_key: string, value: string) => writes.push(value),
    },
  })) {
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }
  let order!: ReturnType<typeof useOmniDockOrder>
  const app = renderer().createApp({
    setup: () => {
      order = useOmniDockOrder(['a', 'b', 'c'])

      order.rail.value = rail as unknown as HTMLElement

      return () => h('view')
    },
  })

  app.mount(node('root'))

  t.after(() => {
    app.unmount()

    for (const [key, descriptor] of originals) {
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, key)
      }
    }
  })
  /** 发出真实 EventTarget 指针事件。
   * @param type 事件名称。
   * @param x 水平坐标。
   * @param extra 其他事件属性。
   */
  function pointer(type: string, x = 20, extra = {}) {
    return rail.dispatchEvent(
      Object.assign(new Event(type, { cancelable: true }), {
        pointerId: 1,
        button: 0,
        pointerType: 'mouse',
        clientX: x,
        clientY: 100,
        ...extra,
      }),
    )
  }

  pointer('pointerdown')

  pointer('pointermove', 22)

  pointer('pointerup', 22)

  assert.equal(writes.length, 0)

  assert.equal(pointer('click', 20, { detail: 1 }), true)

  pointer('pointerdown')

  pointer('pointermove', 100)

  assert.equal(order.drag.value?.to, 2)

  pointer('pointerup', 100)

  assert.deepEqual(order.order.value, ['b', 'c', 'a'])

  assert.equal(writes.length, 1)

  assert.equal(pointer('click', 100, { detail: 1 }), false)

  assert.equal(pointer('click', 100, { detail: 0 }), true)

  pointer('pointerdown')

  pointer('pointermove', 100)

  win.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }))

  assert.equal(order.drag.value, null)

  for (const event of ['blur', 'resize']) {
    pointer('pointerdown')

    pointer('pointermove', 100)

    win.dispatchEvent(new Event(event))

    assert.equal(order.drag.value, null)
  }

  pointer('pointerdown')

  pointer('pointermove', 100)

  pointer('pointercancel')

  assert.equal(order.drag.value, null)

  pointer('pointerdown', 20, { pointerType: 'touch' })

  pointer('pointermove', 100, { pointerType: 'touch' })

  assert.equal(order.drag.value, null)

  assert.equal(writes.length, 1)
})
