import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { readFileSync } from 'node:fs'
import { computed, h, nextTick, ref, type SetupContext } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { compileStyle } from '@vue/compiler-sfc'
import type { RemoteMemory } from '@coder/protocol/computerMemory'
import type {
  RemoteBattery,
  RemoteCliAuthentication,
  RemoteConversation,
  RemoteTemperature,
} from '../src/types/protocol'
import type { CliProvider } from '../src/services/cliProfiles'
import { usePreferencesStore } from '../src/store/preferences'
import { useProjectStore } from '../src/store/project'
import { useThreadStore } from '../src/store/thread'
import { useUsageStore } from '../src/store/usage'
import { message } from '../src/services/message'
import { transport } from '../src/services/transport'
import { useRelaySecret } from '../src/composables/useRelaySecret'
import { useAssistant } from '../src/pages/workspace/components/assistant/useAssistant'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'

/** 触发真实页面绑定的点击并等待视图同步。
 * @param element 目标按钮或遮罩。
 */
async function click(element: HostNode) {
  const listeners = element.props.onClick as
    ((event: unknown) => unknown) | ((event: unknown) => unknown)[]
  const event = {
    stopPropagation: () => {},
  }

  for (const listener of Array.isArray(listeners) ? listeners : [listeners]) {
    await listener(event)
  }

  // 首次打开设置时，组件需要等异步模块加载后才会渲染。
  if (element.props['aria-label'] === '打开设置') {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }

  await nextTick()
}

/** 挂载工作区页面，隔离设备请求，保留页面、侧栏和接入菜单模板。
 * @param platform 条件编译的平台。
 * @param context 当前测试生命周期，用于恢复帧调度环境。
 * @param connected 页面启动时的连接状态。
 * @param realOmni 是否使用真实的全能模式控件和设置面板。
 * @param realSchedules 是否使用真实定时任务抽屉和动画。
 */
function fixture(
  platform: 'h5' | 'app',
  context: TestContext,
  connected = true,
  realOmni = false,
  realSchedules = false,
) {
  const previousFrame = Object.getOwnPropertyDescriptor(
    globalThis,
    'requestAnimationFrame',
  )
  const previousCancel = Object.getOwnPropertyDescriptor(
    globalThis,
    'cancelAnimationFrame',
  )

  Object.defineProperties(globalThis, {
    requestAnimationFrame: {
      configurable: true,
      value: (callback: () => void) => setTimeout(callback, 16),
    },
    cancelAnimationFrame: {
      configurable: true,
      value: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
    },
  })

  context.after(() => {
    for (const [key, descriptor] of [
      ['requestAnimationFrame', previousFrame],
      ['cancelAnimationFrame', previousCancel],
    ] as const) {
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, key)
      }
    }
  })

  setActivePinia(createPinia())
  const preferences = usePreferencesStore()
  const projects = useProjectStore()
  const threads = useThreadStore()
  const usage = useUsageStore()
  const settingsStorageError = ref('')

  projects.groups = [
    {
      id: 'project',
      name: '移动端项目',
      path: 'D:/project',
      collapsed: false,
      threads: [
        {
          id: 'thread',
          projectId: 'project',
          name: '历史会话',
          updatedAt: 0,
          turns: [],
        },
      ],
      nextCursor: null,
      loading: false,
      loaded: true,
      error: '',
    },
  ]
  const mode = ref<'compact' | 'medium' | 'expanded'>('compact')
  const viewportWidth = ref(360)
  const chatFrameBottom = ref(0)
  const sidebarWidth = ref(280)
  const resourceEnabled = ref(false)
  const battery = ref<RemoteBattery | null>(null)
  const temperature = ref<RemoteTemperature | null>(null)
  const memory = ref<RemoteMemory | null>(null)
  const metricsNow = Date.now()
  const omniActive = ref(false)
  let reportMainWidth: ((width: number) => void) | undefined
  const sidebarVisible = ref(false)
  const closed = ref(false)
  const connecting = ref(false)
  const connectedState = ref(connected)
  const initialConnectionPending = ref(false)
  const connectionVisible = ref(false)
  const connectionError = ref('')
  let activityRefreshes = 0
  const createdProjects: (string | null | undefined)[] = []
  const projectSelections: boolean[] = []
  let back = () => false
  const workspace = {
    relaySecret: useRelaySecret(),
    projects,
    threads,
    usage,
    sidebarVisible,
    connecting,
    connected: connectedState,
    initialConnectionPending,
    connectionError,
    visibleThreadError: ref(''),
    visibleConnectionError: ref(''),
    connectionVisible,
    usageAvailable: ref(false),
    localModel: ref(false),
    cliRestartAvailable: ref(false),
    canSwitchCli: ref(true),
    cliCapabilities: ref<string[]>([]),
    draft: ref('未发送草稿'),
    inputHistory: ref([]),
    skillCatalog: { error: ref(''), skills: ref([]), loading: ref(false) },
    projectPicker: {
      open: (preferNative = false) => projectSelections.push(preferNative),
      nativePicking: ref(false),
      switchingBlocked: ref(false),
      error: ref(''),
      visible: ref(false),
      adding: ref(false),
      name: ref(''),
      path: ref(''),
      page: ref(null),
      browsing: ref(false),
      saving: ref(false),
    },
    promptQueue: { current: ref([]), sending: ref(false) },
    models: ref([]),
    model: ref(''),
    effort: ref(''),
    fast: ref(false),
    status: ref('connected'),
    managedThread: ref(null),
    managementAction: ref('rename'),
    managementLoading: ref(false),
    managementError: ref(''),
    authentication: {
      visible: ref(false),
      state: ref<RemoteCliAuthentication | null>(null),
      busy: ref(false),
      refresh: async () => {},
    },
    cliProviders: ref(['codex', 'grok', 'deepseek']),
    cliDormant: ref(false),
    cliLoading: ref(false),
    cliAuthentication: ref({}),
    cliLogoutProviders: ref([]),
    loggingOutCli: ref(null),
    runningCliProviders: ref([]),
    unifiedWorkspace: ref(true),
    canSwitchExecution: ref(true),
    remoteQueueSending: ref(false),
    steeringAllPrompts: ref(false),
    canCompact: ref(false),
    canQueueCompaction: ref(false),
    compactionQueued: ref(false),
    newThreadSending: ref(false),
    submitting: ref(false),
    executionLoading: ref(false),
    sidebarLoading: ref(false),
    fetchingDesktopThreadId: ref(''),
    exportingThreadId: ref(''),
    modelCatalog: ref([]),
    modelCatalogError: ref(''),
    modelCatalogLoading: ref(false),
    currentPromptCategory: ref(''),
    currentKnowledgeScope: ref([]),
    knowledgeScopeAvailable: ref(false),
    setKnowledgeScope: async () => {},
    attachments: {
      files: ref([]),
      error: ref(''),
      picking: ref(false),
      uploading: ref(false),
    },
    refreshCliActivity: () => activityRefreshes++,
    switchCli: async (provider: CliProvider) => {
      void provider
    },
    newThread: (projectId?: string | null) => {
      createdProjects.push(projectId)

      return true
    },
    selectThread: async (projectId: string, threadId: string) => {
      const group = projects.groups.find(({ id }) => id === projectId)
      const thread = group?.threads.find(({ id }) => id === threadId)

      if (!thread) {
        return false
      }

      threads.current = thread

      return true
    },
    supports: (capability: string) =>
      capability === 'device.memory' && resourceEnabled.value,
  }
  const path = new URL('../src/pages/workspace/index.vue', import.meta.url)
  const mocks: Record<string, unknown> = {}
  let assistant: ReturnType<typeof useAssistant> | undefined

  let dismissed = 0

  for (const match of readFileSync(path, 'utf8').matchAll(
    new RegExp("import\\s+\\w+\\s+from\\s+'([^']+\\.vue)'", 'g'),
  )) {
    mocks[match[1]] = { render: () => null }
  }
  const popoverMocks = {
    '@/components/MotionPresence.vue': {
      props: ['visible'],
      setup:
        (props: { visible: boolean }, { slots }: SetupContext) =>
        () =>
          props.visible ? h('view', slots.default?.()) : null,
    },
    '@/composables/usePopoverPosition': {
      usePopoverPosition: () => ({
        anchorId: 'anchor',
        style: ref({}),
        update: () => {},
      }),
    },
    '@/composables/useOutsideDismiss': { useOutsideDismiss: () => {} },
  }
  const sidebar = compileComponent(
    new URL(
      '../src/pages/workspace/components/sidebar/ProjectSidebar.vue',
      import.meta.url,
    ),
    {
      ...popoverMocks,
      '@/composables/useProjectDrag': {
        useProjectDrag: () => ({
          dragging: ref(''),
          target: ref(''),
          consumeClick: () => false,
          cancel: () => {},
        }),
      },
      '@/components/MotionPresence.vue':
        popoverMocks['@/components/MotionPresence.vue'],
    },
    {},
    platform,
  )
  const switcher = compileComponent(
    new URL(
      '../src/pages/workspace/components/connection/CliSwitcher.vue',
      import.meta.url,
    ),
    popoverMocks,
    {},
    platform,
  )

  Object.assign(mocks, popoverMocks, {
    './omni/useOmniMode': {
      useOmniMode: () => ({
        active: omniActive,
        setActive: (enabled: boolean) => {
          omniActive.value = enabled
        },
        panelPins: { progress: false, history: false },
        setPanelPinned: () => {},
      }),
      omniFloatingPanels: ['progress', 'history'],
    },
    ...(platform === 'app' && {
      './omni/OmniHeader.vue': compileComponent(
        new URL('../src/pages/workspace/omni/OmniHeader.vue', import.meta.url),
        { '@/components/AppIcon.vue': { render: () => null } },
        {},
        platform,
      ),
      ...Object.fromEntries(
        [
          './components/battery/ComputerBattery.vue',
          './components/temperature/ComputerTemperature.vue',
          './components/memory/ComputerMemory.vue',
          './components/memory/DesktopNetworkStatus.vue',
        ].map((component) => [
          component,
          compileComponent(new URL(component, path), {}, {}, platform),
        ]),
      ),
    }),
    '@/components/AppFormDialog.vue': {
      props: ['visible'],
      setup:
        (props: { visible: boolean }, { slots }: SetupContext) =>
        () =>
          props.visible ? h('view', slots.default?.()) : null,
    },
    '@/store/preferencesPersistence': {
      preferencesStorageError: settingsStorageError,
    },
    './components/settings/UserSettingsPanel.vue': {
      props: ['settings', 'codexUsageWarningEnabled'],
      emits: ['save', 'toggleCodexUsageWarning'],
      setup:
        (
          props: {
            settings: typeof preferences.userSettings
            codexUsageWarningEnabled: boolean
          },
          { emit }: SetupContext,
        ) =>
        () =>
          h('view', [
            h('button', {
              'aria-label': '即时保存额度提醒',
              'aria-checked': props.codexUsageWarningEnabled,
              onClick: () =>
                emit(
                  'toggleCodexUsageWarning',
                  !props.codexUsageWarningEnabled,
                ),
            }),
            h('button', {
              'aria-label': '即时保存邮件开关',
              onClick: () =>
                emit(
                  'save',
                  {
                    ...props.settings,
                    emailEnabled: !props.settings.emailEnabled,
                  },
                  true,
                ),
            }),
            h('button', {
              'aria-label': '手动保存文本设置',
              onClick: () => emit('save', { ...props.settings }),
            }),
          ]),
    },
    './components/composer/ComposerBar.vue': {
      props: ['projectSelectionAvailable', 'projectPicking', 'disabled'],
      emits: ['selectProject'],
      setup: (
        props: { projectSelectionAvailable: boolean; projectPicking: boolean },
        { expose, emit }: SetupContext,
      ) => {
        expose({ dismissMenus: () => dismissed++, focusInput: () => {} })

        return () =>
          h('button', {
            'aria-label': '测试输入框选择项目',
            disabled: !props.projectSelectionAvailable,
            'aria-busy': props.projectPicking,
            onClick: () => emit('selectProject'),
          })
      },
    },
    './components/sidebar/ProjectSidebar.vue': sidebar,
    './components/sidebar/WorkspaceRightPanel.vue': compileComponent(
      new URL(
        '../src/pages/workspace/components/sidebar/WorkspaceRightPanel.vue',
        import.meta.url,
      ),
      { '@/components/AppIcon.vue': { render: () => null } },
    ),
    './components/connection/CliSwitcher.vue': switcher,
    './components/chat/CliLoginPanel.vue': {
      render: () => h('view', { id: 'test-cli-login' }),
    },
    './components/connection/ConnectionDialog.vue': {
      props: [
        'visible',
        'restartRequired',
        'restartBusy',
        'restartNote',
        'restartError',
      ],
      setup:
        (props: {
          visible: boolean
          restartRequired: boolean
          restartBusy: boolean
        }) =>
        () =>
          h('view', {
            id: 'test-connection-dialog',
            'data-visible': props.visible,
            'data-restart-required': props.restartRequired,
            'data-restart-busy': props.restartBusy,
          }),
    },
    './components/usage/UsageTrigger.vue': compileComponent(
      new URL(
        '../src/pages/workspace/components/usage/UsageTrigger.vue',
        import.meta.url,
      ),
      { '@/components/AppIcon.vue': { render: () => null } },
      {},
      platform,
    ),
    './components/settings/ApiConnectionsDialog.vue': {
      props: ['stacked'],
      setup: (props: { stacked: boolean }) => () =>
        h('view', {
          id: 'test-api-connections',
          'data-stacked': props.stacked,
        }),
    },
    '@/composables/useWorkspace': { useWorkspace: () => workspace },
    '@/composables/useFoldLayout': {
      useFoldLayout: () => ({
        mode,
        width: viewportWidth,
        contentWidth: viewportWidth,
        viewportStyle: ref({ height: '740px' }),
      }),
    },
    '@/composables/useSidebarLayout': {
      useSidebarLayout: () => ({
        collapsed: computed(() => mode.value !== 'compact' && closed.value),
        width: sidebarWidth,
        resizing: ref(false),
        toggle: () => {
          closed.value = !closed.value
        },
      }),
    },
    '@/composables/useComputerBattery': {
      useComputerBattery: () => ({ snapshot: battery }),
    },
    '@/composables/useComputerTemperature': {
      useComputerTemperature: () => ({
        snapshot: temperature,
        now: ref(metricsNow),
      }),
    },
    '@/composables/useComputerMemory': {
      useComputerMemory: () => ({
        status: computed(() => ({ enabled: resourceEnabled.value })),
        snapshot: memory,
      }),
    },
    '@/composables/useScreenshotSuggestion': {
      useScreenshotSuggestion: () => ({ supported: ref(false) }),
    },
    '@/composables/useProjectManagement': {
      useProjectManagement: () => ({
        selected: ref(null),
        saving: ref(false),
        removing: ref(false),
        reordering: ref(false),
        error: ref(''),
      }),
    },
    '@/composables/useThemeLifecycle': {
      useThemeLifecycle: () => ({
        name: ref('dark'),
        color: ref('default'),
        className: ref('theme-dark'),
      }),
    },
    '@/composables/useStartupCover': { useStartupCover: () => {} },
    '@/composables/useMessageError': { useMessageError: () => {} },
    '@/composables/useWebPage': {
      useWebPage: () => ({
        visible: ref(false),
        loading: ref(false),
        error: ref(''),
        url: ref(''),
        page: ref(null),
        file: ref(false),
        image: ref(false),
        canReveal: ref(false),
        revealing: ref(false),
        close: () => {},
      }),
    },
    '@/store/appLock': {
      useAppLockStore: () => ({ locked: false, panelVisible: false }),
    },
    '@dcloudio/uni-app': {
      onBackPress: (handler: () => boolean) => {
        back = handler
      },
    },
  })

  if (realOmni) {
    mocks['./components/chat/ChatStream.vue'] = {
      render: () => h('view', { class: 'chat-container' }),
    }

    mocks['./components/assistant/useAssistant'] = {
      useAssistant: (...args: Parameters<typeof useAssistant>) => {
        assistant = useAssistant(...args)

        return assistant
      },
    }

    mocks['./components/settings/UserSettingsPanel.vue'] = compileComponent(
      new URL('./components/settings/UserSettingsPanel.vue', path),
      {
        './DesktopPetSettings.vue': { render: () => null },
      },
      {},
      platform,
    )

    for (const name of [
      'OmniHeader',
      'OmniDock',
      'OmniProgress',
      'OmniCompletion',
      'OmniDirectory',
    ]) {
      mocks['./omni/' + name + '.vue'] = compileComponent(
        new URL(
          '../src/pages/workspace/omni/' + name + '.vue',
          import.meta.url,
        ),
        {
          ...popoverMocks,
          '@/components/AppIcon.vue': { render: () => null },
          '../components/connection/CliSwitcher.vue': switcher,
          '../components/assistant/AssistantMark.vue': {
            props: ['avatar'],
            setup: (props: { avatar?: string }) => () =>
              h('view', { 'data-assistant-avatar': props.avatar }),
          },
          '../components/composer/ContextUsageIcon.vue': { render: () => null },
        },
        {
          document: { fullscreenEnabled: false, removeEventListener: () => {} },
          window: { addEventListener: () => {}, removeEventListener: () => {} },
        },
        platform,
      )
    }
  }

  if (realSchedules) {
    mocks['./components/TaskSchedules.vue'] = compileComponent(
      new URL('./components/TaskSchedules.vue', path),
      {},
      { setInterval, clearInterval },
      platform,
    )
  }
  const component = compileComponent(
    path,
    mocks,
    {
      setInterval,
      clearInterval,
      uni: {
        createSelectorQuery: () => {
          const selectors: string[] = []
          const bottom = chatFrameBottom.value
          const bounds: Record<
            string,
            { top: number; bottom: number; height: number }
          > = {
            '.omni-header': { top: 15, bottom: 114, height: 99 },
            '.workspace-main.omni-workspace': {
              top: 15,
              bottom: 740,
              height: 725,
            },
          }

          if (bottom > 114) {
            bounds['.single-screen-chat .chat-scroll-frame'] = {
              top: 114,
              bottom,
              height: bottom - 114,
            }
          }
          const query = {
            select: (selector: string) => {
              selectors.push(selector)

              return query
            },
            boundingClientRect: () => query,
            exec: (
              callback: (results: ((typeof bounds)[string] | null)[]) => void,
            ) =>
              callback(selectors.map((selector) => bounds[selector] ?? null)),
          }

          return query
        },
      },
      ResizeObserver: class {
        /** 捕获工作区的尺寸回调，由测试控制布局过渡。
         * @param notify 上报实际容器宽度的回调。
         */
        constructor(
          notify: (entries: { contentRect: { width: number } }[]) => void,
        ) {
          reportMainWidth = (width) => notify([{ contentRect: { width } }])
        }

        /** 已注册的尺寸回调由测试主动触发。 */
        observe() {}

        /** 释放尺寸回调，模拟停止观察。 */
        disconnect() {
          reportMainWidth = undefined
        }
      },
    },
    platform,
  )
  const root = node('root')
  const app = renderer((type) =>
    Object.assign(node(type), {
      querySelector: () => null,
      querySelectorAll: () => [],
    }),
  ).createApp(component)

  app.mount(root)

  return {
    root,
    app,
    mode,
    viewportWidth,
    chatFrameBottom,
    sidebarWidth,
    resourceEnabled,
    battery,
    temperature,
    memory,
    metricsNow,
    reportMainWidth: (width: number) => reportMainWidth?.(width),
    preferences,
    assistant,
    settingsStorageError,
    workspace,
    connectionVisible,
    createdProjects,
    projectSelections,
    back: () => back(),
    dismissed: () => dismissed,
    activityRefreshes: () => activityRefreshes,
  }
}

test('App 从定时任务按钮打开真实抽屉，加载空列表并可关闭后重开', async (context) => {
  const requests: string[] = []

  context.mock.method(transport, 'request', async (action: string) => {
    requests.push(action)

    return { tasks: [] }
  })
  const f = fixture('app', context, true, true, true)

  try {
    f.workspace.cliCapabilities.value = ['taskSchedules']

    await click(
      find(f.root, (item) => item.props['aria-label'] === '开启小R全能模式')!,
    )

    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt < 2) {
        await click(
          find(f.root, (item) => item.props['aria-label'] === '收起的功能')!,
        )
      } else {
        await click(
          find(f.root, (item) => item.props['aria-label'] === '收起的功能')!,
        )

        await click(
          find(
            f.root,
            (item) => item.props['aria-label'] === '恢复到底栏：定时任务',
          )!,
        )
      }

      const button = find(
        f.root,
        (item) =>
          item.type === 'button' &&
          Boolean(find(item, (child) => child.text === '定时任务')),
      )!

      assert.ok(button)

      await click(button)

      await new Promise((resolve) => setTimeout(resolve, 30))

      const dialog = find(
        f.root,
        (item) =>
          item.props.role === 'dialog' &&
          item.props['aria-label'] === '定时任务',
      )

      assert.ok(dialog)

      assert.ok(
        find(
          f.root,
          (item) =>
            String(item.props.class).includes('app-form-dialog-backdrop') &&
            String(item.props.class).includes('shown'),
        ),
      )

      assert.ok(find(dialog, (item) => item.text.includes('暂无定时任务')))

      assert.equal(
        requests.filter((action) => action === 'taskSchedules.list').length,
        attempt + 1,
      )

      await click(
        find(dialog, (item) => item.props['aria-label'] === '关闭定时任务')!,
      )

      await new Promise((resolve) => setTimeout(resolve, 200))

      assert.equal(
        find(
          f.root,
          (item) =>
            item.props.role === 'dialog' &&
            item.props['aria-label'] === '定时任务',
        ),
        undefined,
      )
    }
  } finally {
    f.app.unmount()
  }
})

test('小R从底部菜单切换 Codex 账号后读取对应额度，旧请求晚到也不会串号', async (context) => {
  const f = fixture('app', context, true, true)
  const assistant = f.assistant!
  const accounts = ['codex', 'codex2'] as const
  const catalog = accounts.map((provider) => ({
    id: `cli:${provider}:gpt`,
    label: 'GPT · ' + provider,
  }))
  let state = {
    revision: 1,
    model: { id: catalog[0].id, effort: '' },
    turns: [],
    reminders: [],
  }
  let finishFirst!: (value: unknown) => void
  const first = new Promise((resolve) => {
    finishFirst = resolve
  })
  const quota = (usedPercent: number) => ({
    fetchedAt: 1,
    buckets: [
      {
        id: 'codex',
        name: 'Codex',
        secondary: null,
        primary: { usedPercent, windowDurationMins: 300 },
      },
    ],
  })
  const calls: string[] = []

  context.mock.method(
    transport,
    'request',
    async (
      action: string,
      payload: { provider?: string; model?: typeof state.model },
    ) => {
      if (action === 'assistant.state') {
        return state
      }

      if (action === 'assistant.models') {
        return catalog
      }

      if (action === 'assistant.apply' && payload.model) {
        state = { ...state, revision: state.revision + 1, model: payload.model }

        return state
      }

      if (action === 'usage.readProvider') {
        calls.push(payload.provider!)

        return payload.provider === 'codex' ? first : quota(20)
      }

      return []
    },
  )
  const reading = () =>
    find(f.root, (item) => item.props.class === 'quota-percent')?.text
  const settle = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve))

    await nextTick()
  }

  try {
    f.workspace.cliProviders.value = [...accounts]

    f.workspace.cliAuthentication.value = {
      codex: 'authenticated',
      codex2: 'authenticated',
    }

    f.workspace.cliCapabilities.value = ['assistant', 'usage.readProvider']

    f.workspace.usageAvailable.value = true

    f.workspace.usage.update(quota(62))

    assistant.models.value = catalog

    assistant.state.value = state

    await click(
      find(f.root, (item) => item.props['aria-label'] === '开启小R全能模式')!,
    )

    await settle()

    await click(
      find(
        f.root,
        (item) =>
          item.props['aria-label'] === '模型与接入' && item.type === 'button',
      )!,
    )
    const menu = find(
      f.root,
      (item) =>
        item.props.role === 'region' &&
        item.props['aria-label'] === '模型与接入',
    )!

    await click(
      find(
        menu,
        (item) =>
          item.props.role === 'menuitemradio' &&
          item.props['aria-checked'] === false,
      )!,
    )

    await settle()

    assert.equal(assistant.active.value.id, catalog[1].id)

    assert.equal(f.preferences.cliProvider, 'codex')

    assert.deepEqual(calls, [...accounts])

    assert.equal(reading(), '80%')

    finishFirst(quota(90))

    await settle()

    assert.equal(reading(), '80%')

    assert.equal(f.workspace.usage.snapshot.buckets[0].primary?.usedPercent, 62)
  } finally {
    f.app.unmount()
  }
})

for (const platform of ['h5', 'app'] as const) {
  test(platform + ' 全能模式先选接入，关闭登录后仍可重新查看并保留草稿', async (context) => {
    const f = fixture(platform, context, true, true)
    const { authentication, draft } = f.workspace
    const loginPanel = () =>
      find(f.root, (item) => item.props.id === 'test-cli-login')
    const accessButton = () =>
      find(f.root, (item) =>
        String(item.props.class).split(' ').includes('omni-access-link'),
      )
    const accessMenu = () => find(f.root, (item) => item.props.role === 'region' && item.props['aria-label'] === '模型与接入')

    try {
      await click(
        find(f.root, (item) => item.props['aria-label'] === '开启小R全能模式')!,
      )

      assert.equal(loginPanel(), undefined)

      authentication.state.value = { state: 'required' }

      authentication.visible.value = true

      await nextTick()

      assert.equal(loginPanel(), undefined)

      assert.ok(accessMenu())

      await click(find(accessMenu()!, (item) => item.props.role === 'menuitemradio' && item.props['aria-checked'] === true)!)

      await new Promise<void>((resolve) => setImmediate(resolve))

      await nextTick()

      assert.ok(loginPanel())

      await click(accessButton()!)

      assert.equal(loginPanel(), undefined)

      authentication.state.value = { state: 'pending' }

      await nextTick()

      assert.equal(loginPanel(), undefined)

      await click(accessButton()!)

      assert.equal(loginPanel(), undefined)

      assert.ok(accessMenu())

      await click(find(accessMenu()!, (item) => item.props.role === 'menuitemradio' && item.props['aria-checked'] === true)!)

      await new Promise<void>((resolve) => setImmediate(resolve))

      await nextTick()

      assert.ok(loginPanel())

      authentication.state.value = { state: 'authenticated' }

      authentication.visible.value = false

      await nextTick()

      assert.equal(loginPanel(), undefined)

      assert.equal(draft.value, '未发送草稿')
    } finally {
      f.app.unmount()
    }
  })

  test(
    platform + ' 项目进展保留已完成会话，成功打开后移除且只计运行中',
    async (context) => {
      const f = fixture(platform, context, true, true)
      const { projects, threads } = f.workspace
      const group = projects.groups[0]
      const thread = group.threads[0]
      const control = (label: string) =>
        find(f.root, (item) => item.props['aria-label'] === label)!
      const completed = () =>
        find(
          f.root,
          (item) =>
            item.type === 'button' &&
            String(item.props.class).split(' ').includes('omni-task') &&
            Boolean(find(item, (child) => child.text === '已完成')),
        )
      const runningCount = () =>
        find(f.root, (item) => item.props.class === 'omni-progress-count')?.text
      const finish = (turnId: string) =>
        projects.applyStatus(
          {
            threadId: thread.id,
            projectId: group.id,
            turnId,
            running: false,
            status: 'completed',
          },
          '',
        )

      try {
        f.preferences.completionNotificationsEnabled = false

        await click(control('开启小R全能模式'))

        projects.setRunning(thread.id, true, group.id)

        projects.setRunning('other', true, group.id)

        await nextTick()

        assert.equal(runningCount(), '2')

        finish('first-turn')

        await nextTick()

        assert.equal(runningCount(), '1')

        assert.equal(projects.completedConversations.length, 0)

        await click(control('会话进展'))

        assert.ok(completed())

        assert.ok(
          find(
            completed()!,
            (item) => item.props.class === 'omni-task-completed',
          ),
        )

        context.mock.method(f.workspace, 'selectThread', async () => false, {
          times: 1,
        })

        await click(completed()!)

        assert.ok(completed())

        await click(completed()!)

        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.equal(threads.current?.id, thread.id)

        assert.ok(!completed())

        assert.equal(runningCount(), '1')

        projects.setRunning(thread.id, true, group.id)

        await nextTick()

        finish('second-turn')

        await nextTick()

        assert.ok(completed())

        assert.equal(runningCount(), '1')
      } finally {
        f.app.unmount()
      }
    },
  )

  test(
    platform + ' 进入全能模式打开进展列表中第一个运行会话',
    async (context) => {
      const f = fixture(platform, context, true, true)

      const { projects, threads, draft } = f.workspace
      const group = projects.groups[0]
      const later: RemoteConversation = {
        ...group.threads[0],
        id: 'running-first',
        updatedAt: 2,
        running: true,
      }
      const opened = context.mock.method(
        f.workspace,
        'selectThread',
        f.workspace.selectThread,
      )

      try {
        draft.value = ''

        projects.refreshing = true

        await click(
          find(
            f.root,
            (item) => item.props['aria-label'] === '开启小R全能模式',
          )!,
        )

        assert.equal(opened.mock.callCount(), 0)

        group.runningThreadIds = ['running-second', later.id]

        group.threads.push(later)

        projects.refreshing = false

        await nextTick()

        await nextTick()

        assert.equal(opened.mock.callCount(), 1)

        assert.deepEqual(Array.from(opened.mock.calls[0].arguments), [
          group.id,
          later.id,
          undefined,
        ])

        assert.equal(threads.current?.id, later.id)

        assert.ok(find(f.root, (item) => item.props.class === 'chat-container'))

        await click(
          find(f.root, (item) => item.props['aria-label'] === '新对话')!,
        )

        assert.deepEqual(f.createdProjects, [group.id])

        assert.equal(opened.mock.callCount(), 1)
      } finally {
        f.app.unmount()
      }
    },
  )

  test(
    platform + ' 全能模式底栏新对话默认选中当前会话目录',
    async (context) => {
      const f = fixture(platform, context, true, true)
      const { projects, threads } = f.workspace
      const control = (label: string) =>
        find(f.root, (element) => element.props['aria-label'] === label)!
      const project = projects.groups[0]

      context.mock.method(
        f.workspace,
        'newThread',
        (projectId?: string | null) => {
          f.createdProjects.push(projectId)

          projects.selectProject(projectId ?? '')

          threads.reset()

          return true
        },
      )

      try {
        f.workspace.cliCapabilities.value = ['assistant']

        threads.current = project.threads[0]

        projects.selectProject('another-project')

        await nextTick()

        await click(control('开启小R全能模式'))

        const assistantSession = f.assistant!.session.value

        await click(control('新对话'))

        assert.deepEqual(f.createdProjects, [project.id])

        assert.equal(threads.current, null)

        assert.equal(f.assistant!.session.value, assistantSession)

        await click(control('工作目录'))

        const selection = find(
          f.root,
          (element) =>
            element.props['aria-pressed'] === true &&
            String(element.props.class).split(' ').includes('omni-menu-row'),
        )!

        assert.ok(find(selection, (element) => element.text === project.name))

        await click(control('新对话'))

        assert.deepEqual(f.createdProjects, [project.id, project.id])
      } finally {
        f.app.unmount()
      }
    },
  )

  test(
    platform + ' 关闭登录面板后可打开独立聊天，失败后可以重试',
    async (context) => {
      const f = fixture(platform, context, true, true)
      const { authentication, projects, threads } = f.workspace
      const assistant = f.assistant!
      const project = projects.groups[0]
      const control = (label: string) =>
        find(f.root, (element) => element.props['aria-label'] === label)!
      const newChat = () =>
        find(
          find(
            f.root,
            (element) =>
              element.props.role === 'region' &&
              element.props['aria-label'] === '工作目录',
          )!,
          (element) =>
            element.type === 'button' &&
            Boolean(find(element, (child) => child.text === '新聊天')),
        )!
      const pending = Promise.withResolvers<boolean>()
      const create = context.mock.method(f.workspace, 'newThread', () => {
        if (create.mock.callCount() === 0) {
          return pending.promise
        }

        projects.selectProject('general-chat')

        threads.reset()

        return true
      })

      try {
        f.workspace.cliCapabilities.value = ['assistant']

        assistant.draft.value = '小R 草稿'
        const session = assistant.session.value

        authentication.state.value = { state: 'required' }

        authentication.visible.value = true

        await click(control('开启小R全能模式'))

        await click(control('模型与接入'))
        const accessMenu = find(
          f.root,
          (element) =>
            element.props.role === 'region' &&
            element.props['aria-label'] === '模型与接入',
        )!
        const loginPanel = () =>
          find(f.root, (element) => element.props.id === 'test-cli-login')

        await click(
          find(accessMenu, (element) => element.props['aria-checked'] === true)!,
        )

        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.ok(loginPanel())

        await click(
          find(f.root, (element) =>
            String(element.props.class).split(' ').includes('omni-access-link'),
          )!,
        )

        assert.equal(loginPanel(), undefined)

        assert.equal(authentication.visible.value, true)

        await click(control('工作目录'))

        assert.equal(newChat().props.disabled, false)

        assert.equal(newChat().props['aria-pressed'], false)

        await click(newChat())

        assert.equal(newChat().props.disabled, true)

        await click(newChat())

        assert.equal(create.mock.callCount(), 1)

        pending.resolve(false)

        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.equal(newChat().props.disabled, false)

        await click(newChat())

        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.deepEqual(
          Array.from(create.mock.calls, ({ arguments: args }) =>
            Array.from(args),
          ),
          [[undefined], [undefined]],
        )

        assert.equal(projects.currentProjectId, 'general-chat')

        assert.equal(control('工作目录').props['aria-expanded'], false)

        await click(control('工作目录'))

        assert.equal(newChat().props['aria-pressed'], true)

        assert.match(
          String(newChat().props.class),
          new RegExp('workspace-selection-surface'),
        )

        await click(newChat())

        assert.equal(create.mock.callCount(), 2)

        assert.ok(
          find(f.root, (element) => element.props.class === 'chat-container'),
        )

        assert.equal(assistant.draft.value, '小R 草稿')

        assert.equal(assistant.session.value, session)

        assert.equal(project.threads[0].id, 'thread')
      } finally {
        pending.resolve(false)

        f.app.unmount()
      }
    },
  )

  test(
    platform + ' 会话内的工作目录菜单可直接打开小R新草稿',
    async (context) => {
      const f = fixture(platform, context, true, true)
      const { projects, threads } = f.workspace
      const assistant = f.assistant!
      const project = projects.groups[0]
      const control = (label: string) =>
        find(f.root, (element) => element.props['aria-label'] === label)!
      const newAssistant = (name: string) =>
        find(
          f.root,
          (element) =>
            element.type === 'button' &&
            Boolean(find(element, (child) => child.text === name + ' 新会话')),
        )!

      try {
        f.workspace.cliCapabilities.value = ['assistant']

        threads.current = project.threads[0]

        projects.selectProject(project.id)

        await nextTick()

        await click(control('开启小R全能模式'))

        await click(control('工作目录'))

        assert.ok(find(f.root, (element) => element.text === project.path))

        const previousSession = assistant.session.value

        assistant.uploading.value = true

        await nextTick()

        assert.equal(newAssistant('小R同学')?.props.disabled, true)

        assistant.uploading.value = false

        assistant.state.value = {
          revision: 1,
          displayName: '星星',
          model: assistant.active.value,
          turns: [],
          reminders: [],
        }

        await nextTick()

        assert.equal(newAssistant('小R同学'), undefined)

        const action = newAssistant('星星')

        assert.equal(action.props.disabled, false)

        assert.ok(
          find(
            action,
            (element) => element.props['data-assistant-avatar'] === '',
          ),
        )

        assistant.avatarImage.value = 'data:image/svg+xml;base64,avatar'

        await nextTick()

        assert.ok(
          find(
            action,
            (element) =>
              element.props['data-assistant-avatar'] ===
              assistant.avatarImage.value,
          ),
        )

        await click(action)

        assert.notEqual(assistant.session.value, previousSession)

        assert.equal(threads.current?.id, project.threads[0].id)

        assert.equal(f.workspace.draft.value, '未发送草稿')

        assert.deepEqual(f.createdProjects, [])

        assert.equal(control('工作目录').props['aria-expanded'], false)

        await click(control('工作目录'))

        assert.equal(newAssistant('星星'), undefined)
      } finally {
        f.app.unmount()
      }
    },
  )

  test(
    platform + ' 关闭会话完成通知立即清除提醒，重新开启只提醒新完成的会话',
    async (context) => {
      const f = fixture(platform, context, true, true)
      const { projects } = f.workspace
      const assistant = f.assistant!
      const control = (label: string) =>
        find(f.root, (element) => element.props['aria-label'] === label)
      const toggle = () => control('右上角会话完成通知')!
      const notices = () =>
        find(f.root, (element) => element.props.class === 'omni-completions')

      /** 提交同一项目会话的新一轮完成事件和一条小R完成提醒。
       * @param revision 本轮对应的修订号。
       */
      async function complete(revision: number) {
        projects.applyStatus(
          {
            threadId: 'thread',
            projectId: 'project',
            turnId: 'turn-' + revision,
            running: false,
            status: 'completed',
            title: '项目任务 ' + revision,
          },
          '',
        )

        assistant.completionNotice.value = {
          session: 'personal',
          revision,
          title: '小R任务 ' + revision,
          expiresAt: Date.now() + 30000,
        }

        await nextTick()
      }

      try {
        await click(control('开启小R全能模式')!)

        await complete(1)

        assert.ok(control('查看已完成会话 项目任务 1'))

        assert.ok(control('查看已完成小R会话 小R任务 1'))

        await click(control('打开设置')!)

        await click(control('小R同学')!)

        assert.equal(toggle().props['aria-checked'], true)

        await click(toggle())

        assert.equal(toggle().props['aria-checked'], false)

        assert.equal(notices(), undefined)

        await complete(2)

        assert.equal(notices(), undefined)

        assert.equal(projects.groups[0].threads[0].unread, true)

        await click(toggle())

        assert.equal(toggle().props['aria-checked'], true)

        assert.ok(notices())

        assert.equal(control('查看已完成会话 项目任务 1'), undefined)

        assert.equal(control('查看已完成小R会话 小R任务 1'), undefined)

        assert.equal(control('查看已完成会话 项目任务 2'), undefined)

        assert.equal(control('查看已完成小R会话 小R任务 2'), undefined)

        await complete(3)

        assert.ok(control('查看已完成会话 项目任务 3'))

        assert.ok(control('查看已完成小R会话 小R任务 3'))
      } finally {
        f.app.unmount()
      }
    },
  )
}

test('未提供助手会话能力时，工作目录入口沿用全能模式默认目录', async (context) => {
  const f = fixture('h5', context, true, true)
  const { projects, threads } = f.workspace
  const project = projects.groups[0]
  const control = (label: string) =>
    find(f.root, (element) => element.props['aria-label'] === label)!

  try {
    threads.current = project.threads[0]

    await nextTick()

    await click(control('开启小R全能模式'))

    await click(control('工作目录'))

    await click(
      find(
        f.root,
        (element) =>
          element.type === 'button' &&
          Boolean(find(element, (child) => child.text === '小R同学 新会话')),
      )!,
    )

    assert.deepEqual(f.createdProjects, [null])

    assert.equal(control('工作目录').props['aria-expanded'], false)
  } finally {
    f.app.unmount()
  }
})

test('三屏右栏保留各模块的展开状态，单屏隐藏右栏', async (context) => {
  const f = fixture('h5', context)

  /** 查找当前视口渲染的工作区右栏。 */
  const rightPanel = () =>
    find(f.root, (element) => element.props.class === 'workspace-right-anchor')

  try {
    f.preferences.rightPanel.prompts = true

    f.preferences.rightPanel.memoryCollapsed = false

    f.preferences.rightPanel.promptsCollapsed = true

    f.mode.value = 'expanded'

    await nextTick()

    assert.ok(rightPanel())

    assert.equal(f.preferences.rightPanel.memoryCollapsed, false)

    assert.equal(f.preferences.rightPanel.promptsCollapsed, true)

    f.preferences.rightPanel.memoryCollapsed = true

    f.preferences.rightPanel.promptsCollapsed = false

    f.mode.value = 'compact'

    await nextTick()

    assert.equal(rightPanel(), undefined)

    f.mode.value = 'expanded'

    await nextTick()

    assert.ok(rightPanel())

    assert.equal(f.preferences.rightPanel.memoryCollapsed, true)

    assert.equal(f.preferences.rightPanel.promptsCollapsed, false)
  } finally {
    f.app.unmount()
  }
})

test('右栏按聊天区的剩余宽度收起，并恢复各卡片的手动偏好', async (context) => {
  const f = fixture('h5', context)

  /** 查找具有指定标签的右栏控件。
   * @param label 控件当前的无障碍标签。
   */
  const control = (label: string) =>
    find(
      f.root,
      (element) =>
        element.type === 'button' && element.props['aria-label'] === label,
    )

  try {
    f.resourceEnabled.value = true

    f.mode.value = 'expanded'

    f.viewportWidth.value = 1390

    f.sidebarWidth.value = 320

    await nextTick()

    f.reportMainWidth(1070)

    await nextTick()

    assert.ok(control('展开内存监控'))

    assert.ok(control('展开智能体切换'))

    assert.equal(f.preferences.rightPanel.memoryCollapsed, false)

    assert.equal(f.preferences.rightPanel.promptsCollapsed, false)

    await click(control('展开智能体切换')!)

    assert.ok(control('收起智能体切换'))

    assert.ok(control('展开内存监控'))

    const workspace = find(f.root, (element) =>
      String(element.props.class).split(' ').includes('workspace'),
    )!

    await click(workspace)

    assert.ok(control('展开智能体切换'))

    f.viewportWidth.value = 1560

    f.sidebarWidth.value = 280

    await nextTick()

    assert.ok(control('展开智能体切换'), '实际宽度未增长前保持收起')

    f.reportMainWidth(1280)

    await nextTick()

    assert.ok(control('收起内存监控'))

    assert.ok(control('收起智能体切换'))

    await click(control('收起内存监控')!)

    assert.equal(f.preferences.rightPanel.memoryCollapsed, true)

    f.sidebarWidth.value = 420

    await nextTick()

    assert.ok(control('展开智能体切换'), '拖宽左栏时提前收起避免覆盖')

    f.reportMainWidth(1140)

    await nextTick()

    f.sidebarWidth.value = 280

    await nextTick()

    assert.ok(control('展开智能体切换'), '等左栏实际腾出空间再展开')

    f.reportMainWidth(1280)

    await nextTick()

    assert.ok(control('展开内存监控'))

    assert.ok(control('收起智能体切换'))
  } finally {
    f.app.unmount()
  }
})

for (const platform of ['h5', 'app'] as const) {
  test(platform + ' 的 API 接入管理随折叠布局切换', async (context) => {
    const f = fixture(platform, context)

    try {
      for (const mode of [
        'compact',
        'medium',
        'expanded',
        'compact',
      ] as const) {
        f.mode.value = mode

        await nextTick()

        const dialog = find(
          f.root,
          (element) => element.props.id === 'test-api-connections',
        )

        assert.equal(
          dialog?.props['data-stacked'],
          platform === 'app' && mode === 'compact',
        )
      }
    } finally {
      f.app.unmount()
    }
  })

  test(
    platform + ' 页面连接额度提醒开关，即时保存且错误时保留面板',
    async (context) => {
      const success = context.mock.method(message, 'success', () => {})
      const error = context.mock.method(message, 'error', () => {})
      const f = fixture(platform, context)

      try {
        await click(
          find(
            f.root,
            (element) => element.props['aria-label'] === '打开设置',
          )!,
        )
        const toggle = find(
          f.root,
          (element) => element.props['aria-label'] === '即时保存额度提醒',
        )!

        assert.equal(toggle.props['aria-checked'], true)

        await click(toggle)

        assert.equal(f.preferences.codexUsageWarningEnabled, false)

        assert.equal(toggle.props['aria-checked'], false)

        assert.equal(success.mock.callCount(), 0)

        f.settingsStorageError.value = '设置暂未保存，请检查设备存储空间后重试'

        await click(toggle)

        assert.deepEqual(
          [...error.mock.calls[0].arguments],
          ['设置暂未保存，请检查设备存储空间后重试'],
        )

        assert.ok(
          find(
            f.root,
            (element) => element.props['aria-label'] === '即时保存额度提醒',
          ),
        )
      } finally {
        f.app.unmount()
      }
    },
  )

  test(
    platform +
      ' 输入框目录入口连接新建项目流程，没有当前项目仍可选择且等待期间禁用',
    async (context) => {
      const f = fixture(platform, context)

      try {
        f.workspace.projects.currentProjectId = ''

        await nextTick()

        const button = find(
          f.root,
          (element) => element.props['aria-label'] === '测试输入框选择项目',
        )!

        assert.equal(button.props.disabled, false)

        await click(button)

        assert.deepEqual(f.projectSelections, [true])

        f.workspace.projectPicker.nativePicking.value = true

        await nextTick()

        assert.equal(button.props.disabled, true)

        assert.equal(button.props['aria-busy'], true)

        f.workspace.projectPicker.nativePicking.value = false

        f.workspace.connected.value = false

        await nextTick()

        assert.equal(button.props.disabled, true)
      } finally {
        f.app.unmount()
      }
    },
  )

  test(
    platform + ' Grok 授权失败后菜单仍发起切换，失败原因即时可见',
    async (context) => {
      const f = fixture(platform, context)
      const notices = context.mock.method(message, 'error', () => {})
      const switching = context.mock.method(
        f.workspace,
        'switchCli',
        async () => {
          f.workspace.connectionError.value = '目标 CLI 连接失败，请重试'
        },
      )

      try {
        f.mode.value = 'expanded'

        f.preferences.cliProvider = 'grok'

        f.workspace.cliProviders.value.push('grok')

        f.workspace.authentication.visible.value = true

        f.workspace.authentication.state.value = {
          state: 'unavailable',
          message: '未获取到 Grok 授权地址，请检查 CLI 版本和网络后重试',
        }

        f.workspace.threads.current = {
          id: 'thread',
          projectId: 'project',
          name: '原聊天',
          updatedAt: 0,
          turns: [],
          readOnly: true,
          execution: { provider: 'grok' },
        }

        await nextTick()

        assert.equal(
          find(f.root, (element) =>
            String(element.props['aria-label']).startsWith('切换 CLI'),
          )!.props.disabled,
          false,
        )

        await click(
          find(f.root, (element) =>
            String(element.props['aria-label']).startsWith('切换 CLI'),
          )!,
        )

        await click(
          find(
            f.root,
            (element) =>
              element.props.role === 'menuitemradio' &&
              Boolean(find(element, (child) => child.text === 'Deep Code')),
          )!,
        )

        assert.equal(switching.mock.callCount(), 1)

        assert.equal(switching.mock.calls[0].arguments[0], 'deepseek')

        assert.equal(notices.mock.callCount(), 1)

        assert.equal(
          notices.mock.calls[0].arguments[0],
          '目标 CLI 连接失败，请重试',
        )

        f.workspace.threads.current.archived = true

        await nextTick()

        assert.equal(
          find(f.root, (element) =>
            String(element.props['aria-label']).startsWith('切换 CLI'),
          )!.props.disabled,
          true,
          '归档会话仍禁止切换执行接入',
        )
      } finally {
        f.app.unmount()
      }
    },
  )

  test(
    platform + ' 设置开关即时保存不关闭面板也不提示成功，手动保存仍反馈',
    async (context) => {
      const success = context.mock.method(message, 'success', () => {})
      const f = fixture(platform, context)

      try {
        await click(
          find(
            f.root,
            (element) => element.props['aria-label'] === '打开设置',
          )!,
        )

        await click(
          find(
            f.root,
            (element) => element.props['aria-label'] === '即时保存邮件开关',
          )!,
        )

        assert.equal(f.preferences.userSettings.emailEnabled, true)

        assert.equal(success.mock.callCount(), 0)

        assert.ok(
          find(
            f.root,
            (element) => element.props['aria-label'] === '即时保存邮件开关',
          ),
        )

        await click(
          find(
            f.root,
            (element) => element.props['aria-label'] === '手动保存文本设置',
          )!,
        )

        assert.equal(success.mock.callCount(), 1)

        assert.equal(
          find(
            f.root,
            (element) => element.props['aria-label'] === '即时保存邮件开关',
          ),
          undefined,
        )
      } finally {
        f.app.unmount()
      }
    },
  )

  test(platform + ' 开关自动保存失败仍提示错误并保留面板', async (context) => {
    const success = context.mock.method(message, 'success', () => {})
    const error = context.mock.method(message, 'error', () => {})
    const f = fixture(platform, context)

    try {
      f.settingsStorageError.value = '设置暂未保存，请检查设备存储空间后重试'

      await click(
        find(f.root, (element) => element.props['aria-label'] === '打开设置')!,
      )

      await click(
        find(
          f.root,
          (element) => element.props['aria-label'] === '即时保存邮件开关',
        )!,
      )

      assert.equal(success.mock.callCount(), 0)

      assert.equal(
        error.mock.calls[0].arguments[0],
        f.settingsStorageError.value,
      )

      assert.ok(
        find(
          f.root,
          (element) => element.props['aria-label'] === '即时保存邮件开关',
        ),
      )
    } finally {
      f.app.unmount()
    }
  })
}

for (const platform of ['h5', 'app'] as const) {
  test(
    platform +
      ' 先点击项目标题再点新会话，页面提交刚点击的空项目而非原会话项目',
    async (context) => {
      const f = fixture(platform, context)

      try {
        f.workspace.threads.current = {
          ...f.workspace.projects.groups[0].threads[0],
        }

        f.workspace.projects.groups.push({
          id: 'selected-empty-project',
          name: '测试AI',
          path: 'D:/test-ai',
          threads: [],
          nextCursor: null,
          loading: false,
          loaded: true,
          collapsed: true,
          error: '',
        })

        await nextTick()
        const heading = find(
          f.root,
          (element) =>
            element.props['data-project-id'] === 'selected-empty-project',
        )!
        const project = find(heading, (element) =>
          String(element.props.class).split(' ').includes('project-toggle'),
        )!

        await click(project)

        assert.equal(f.workspace.threads.current?.projectId, 'project')

        await click(
          find(f.root, (element) => element.props['aria-label'] === '新会话')!,
        )

        assert.deepEqual(f.createdProjects, ['selected-empty-project'])

        f.workspace.threads.current = null

        await nextTick()

        await click(project)

        assert.deepEqual(f.createdProjects, [
          'selected-empty-project',
          'selected-empty-project',
        ])
      } finally {
        f.app.unmount()
      }
    },
  )

  test(
    platform + ' 顶部新会话优先使用打开会话的项目，草稿使用已选项目',
    async (context) => {
      const f = fixture(platform, context)

      try {
        f.workspace.threads.current = {
          ...f.workspace.projects.groups[0].threads[0],
        }

        f.workspace.projects.currentProjectId = 'another-project'

        await nextTick()

        const session = find(
          f.root,
          (element) => element.props['aria-label'] === '新会话',
        )!

        assert.ok(session)

        assert.equal(session.props.disabled, false)

        await click(session)

        assert.deepEqual(f.createdProjects, ['project'])

        f.workspace.threads.current = null

        f.workspace.projects.currentProjectId = 'draft-project'

        await nextTick()

        await click(session)

        assert.deepEqual(f.createdProjects, ['project', 'draft-project'])
      } finally {
        f.app.unmount()
      }
    },
  )

  test(
    platform + ' 启动与断线横幅延迟六秒，连接恢复立即隐藏并取消旧计时',
    async (context) => {
      context.mock.timers.enable({ apis: ['setTimeout'] })

      const f = fixture(platform, context, false)
      const banner = () =>
        find(f.root, (element) => element.props.class === 'connection-banner')

      try {
        assert.equal(banner(), undefined)

        context.mock.timers.tick(5999)

        await nextTick()

        assert.equal(banner(), undefined)

        context.mock.timers.tick(1)

        await nextTick()

        assert.ok(banner())

        f.workspace.connected.value = true

        await nextTick()

        assert.equal(banner(), undefined)

        f.workspace.connected.value = false

        context.mock.timers.tick(2000)

        f.workspace.connected.value = true

        context.mock.timers.tick(4000)

        await nextTick()

        assert.equal(banner(), undefined)

        f.workspace.connected.value = false

        context.mock.timers.tick(2000)

        f.workspace.status.value = 'reconnecting'

        context.mock.timers.tick(3999)

        await nextTick()

        assert.equal(banner(), undefined)

        context.mock.timers.tick(1)

        await nextTick()

        assert.ok(banner())

        f.workspace.connected.value = true

        f.workspace.connected.value = false

        await nextTick()

        assert.equal(banner(), undefined)

        context.mock.timers.tick(6000)

        await nextTick()

        assert.ok(banner())
      } finally {
        f.app.unmount()
      }
    },
  )

  test(platform + ' 未连接时点击连接设置才打开连接弹窗', async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout'] })

    const f = fixture(platform, context)

    try {
      f.workspace.connected.value = false

      context.mock.timers.tick(6000)

      await nextTick()

      assert.equal(f.workspace.connectionVisible.value, false)

      const button = find(
        f.root,
        (element) => element.props.class === 'connection-settings',
      )!

      assert.ok(button)

      await click(button)

      assert.equal(f.workspace.connectionVisible.value, true)
    } finally {
      f.app.unmount()
    }
  })

  test(
    platform + ' 后台任务运行及提交期间右上角加号仍打开页内项目选择',
    async (context) => {
      const f = fixture(platform, context)

      try {
        const button = find(
          f.root,
          (element) => element.props['aria-label'] === '新建项目会话',
        )!

        await click(button)

        f.workspace.projects.runningIds = ['thread']

        await nextTick()

        assert.equal(Boolean(button.props.disabled), false)

        await click(button)

        f.workspace.projects.runningIds = []

        f.workspace.threads.sending = true

        f.workspace.remoteQueueSending.value = true

        await nextTick()

        assert.equal(Boolean(button.props.disabled), false)

        await click(button)

        assert.deepEqual(f.projectSelections, [true, false, false])

        f.workspace.connected.value = false

        await nextTick()

        await click(button)

        assert.equal(f.workspace.connectionVisible.value, true)

        assert.equal(f.projectSelections.length, 3)
      } finally {
        f.app.unmount()
      }
    },
  )

  test(
    platform + ' 右上角选择目录期间显示加载并禁用按钮，完成后恢复',
    async (context) => {
      const f = fixture(platform, context)

      try {
        const button = find(
          f.root,
          (element) => element.props['aria-label'] === '新建项目会话',
        )!

        assert.ok(button)

        assert.equal(button.props['aria-busy'], false)

        assert.equal(Boolean(button.props.disabled), false)

        f.workspace.projectPicker.nativePicking.value = true

        await nextTick()

        assert.equal(button.props['aria-label'], '正在选择目录')

        assert.equal(button.props['aria-busy'], true)

        assert.equal(button.props.disabled, true)

        assert.ok(
          find(button, (element) => element.props.class === 'loading-orbit'),
        )

        f.workspace.projectPicker.nativePicking.value = false

        await nextTick()

        assert.equal(button.props['aria-label'], '新建项目会话')

        assert.equal(button.props['aria-busy'], false)

        assert.equal(Boolean(button.props.disabled), false)

        assert.equal(
          find(button, (element) => element.props.class === 'loading-orbit'),
          undefined,
        )
      } finally {
        f.app.unmount()
      }
    },
  )

  test(platform + ' 各视口工作台移除向日葵入口', async (context) => {
    const f = fixture(platform, context)

    try {
      for (const mode of ['compact', 'medium', 'expanded'] as const) {
        f.mode.value = mode

        await nextTick()

        assert.equal(
          find(
            f.root,
            (element) =>
              element.props['aria-label'] === '打开向日葵设备管理' ||
              element.props['data-tooltip'] === '向日葵',
          ),
          undefined,
        )
      }
    } finally {
      f.app.unmount()
    }
  })

  test(
    platform + ' 底部不显示 CLI 或会话错误横条，错误状态仍由业务保留',
    async (context) => {
      const f = fixture(platform, context)

      try {
        for (const provider of ['codex', 'deepseek'] as const) {
          f.preferences.cliProvider = provider

          f.workspace.visibleConnectionError.value = provider + ' 初始化失败'

          f.workspace.visibleThreadError.value = '任务执行失败'

          f.workspace.cliRestartAvailable.value = true

          await nextTick()

          assert.equal(
            find(f.root, (element) =>
              String(element.props.class)
                .split(' ')
                .includes('workspace-error'),
            ),
            undefined,
          )

          assert.equal(
            find(
              f.root,
              (element) => element.props['aria-label'] === '关闭错误提示',
            ),
            undefined,
          )

          assert.equal(
            f.workspace.visibleConnectionError.value,
            provider + ' 初始化失败',
          )

          assert.equal(f.workspace.visibleThreadError.value, '任务执行失败')
        }
      } finally {
        f.app.unmount()

        message.close()
      }
    },
  )
}

for (const mode of ['compact', 'medium', 'expanded'] as const) {
  test(
    'App ' + mode + ' 设置和额度无需等待网络即可开关，打开抽屉释放旧遮罩',
    async (context) => {
      const f = fixture('app', context)

      try {
        f.mode.value = mode

        f.workspace.usageAvailable.value = true

        f.workspace.connecting.value = true

        await nextTick()
        const settings = find(
          f.root,
          (element) => element.props['aria-label'] === '打开设置',
        )!
        const quota = find(f.root, (element) =>
          String(element.props.class).includes('quota-trigger'),
        )!
        const panel = (name: string) =>
          find(f.root, (element) =>
            String(element.props.class).split(' ').includes(name),
          )

        await click(settings)

        assert.ok(panel('settings-dialog'))

        await click(settings)

        assert.equal(panel('settings-dialog'), undefined)

        await click(quota)

        assert.ok(panel('quota-popover'))

        await click(settings)

        assert.equal(panel('quota-popover'), undefined)

        assert.ok(panel('settings-dialog'))

        assert.ok(f.dismissed() >= 4)

        if (mode === 'compact') {
          await click(
            find(
              f.root,
              (element) => element.props['aria-label'] === '打开项目侧栏',
            )!,
          )

          assert.equal(panel('settings-dialog'), undefined)

          assert.equal(f.workspace.sidebarVisible.value, true)

          await click(
            find(
              f.root,
              (element) => element.props['aria-label'] === '关闭项目侧栏',
            )!,
          )

          assert.equal(f.workspace.sidebarVisible.value, false)
        }
      } finally {
        f.app.unmount()
      }
    },
  )
}

for (const platform of ['h5', 'app'] as const) {
  test(
    platform +
      ' 点击三横线直接显示侧栏、项目、会话和全部接入，遮罩及返回键关闭并保留草稿',
    async (context) => {
      const f = fixture(platform, context)

      try {
        const sidebar = find(f.root, (element) =>
          String(element.props.class).split(' ').includes('workspace-sidebar'),
        )!
        const trigger = find(
          f.root,
          (element) => element.props['aria-label'] === '打开项目侧栏',
        )!

        assert.equal(sidebar.style.display, 'none')

        await click(trigger)

        assert.notEqual(sidebar.style.display, 'none')

        await new Promise((done) => setTimeout(done, 32))

        assert.ok(String(sidebar.props.class).includes('drawer-open'))

        assert.deepEqual(
          { ...(sidebar.props.style as object) },
          { width: '280px', '--sidebar-width': '280px' },
        )

        assert.ok(find(sidebar, (element) => element.text === '移动端项目'))

        assert.ok(find(sidebar, (element) => element.text === '历史会话'))

        await click(
          find(
            sidebar,
            (element) => element.props['aria-label'] === '管理会话：历史会话',
          )!,
        )

        assert.ok(
          find(
            sidebar,
            (element) =>
              element.props.role === 'menu' &&
              element.props['aria-label'] === '会话操作',
          ),
        )

        assert.equal(f.back(), true)

        await nextTick()

        assert.equal(
          find(
            sidebar,
            (element) =>
              element.props.role === 'menu' &&
              element.props['aria-label'] === '会话操作',
          ),
          undefined,
        )

        assert.ok(
          String(sidebar.props.class).includes('drawer-open'),
          '第一次返回只收起行菜单，侧栏保持打开',
        )

        await click(
          find(sidebar, (element) =>
            String(element.props['aria-label']).startsWith('切换 CLI'),
          )!,
        )

        for (const name of [
          'Codex',
          'Grok',
          'Deep Code',
          'Codex',
          'Deep Code',
        ]) {
          assert.ok(
            find(
              sidebar,
              (element) =>
                element.props.role === 'menuitemradio' &&
                element.children.some((child) => child.text === name),
            ),
          )
        }

        await click(
          find(f.root, (element) =>
            String(element.props.class).split(' ').includes('sidebar-backdrop'),
          )!,
        )

        assert.equal(sidebar.props.inert, true)

        assert.equal(String(sidebar.props.class).includes('drawer-open'), false)

        await new Promise((done) => setTimeout(done, 240))

        assert.equal(sidebar.style.display, 'none')

        await click(trigger)

        assert.equal(f.back(), true)

        await nextTick()

        await new Promise((done) => setTimeout(done, 240))

        assert.equal(sidebar.style.display, 'none')

        assert.equal(f.workspace.draft.value, '未发送草稿')

        assert.equal(f.back(), false)

        f.mode.value = 'medium'

        await nextTick()

        assert.notEqual(sidebar.style.display, 'none')

        await click(trigger)

        assert.notEqual(sidebar.style.display, 'none')

        assert.equal(sidebar.props.inert, true)

        assert.equal(
          (sidebar.props.style as Record<string, string>).width,
          '0px',
        )

        f.mode.value = 'compact'

        await nextTick()

        await click(trigger)

        assert.notEqual(sidebar.style.display, 'none')
      } finally {
        f.app.unmount()
      }
    },
  )
}

for (const platform of ['h5', 'app'] as const) {
  test(
    platform + ' 宽屏侧栏展开和收起保持挂载并切换过渡宽度',
    async (context) => {
      context.mock.timers.enable({ apis: ['setTimeout'] })
      const f = fixture(platform, context)

      try {
        f.mode.value = 'expanded'

        await nextTick()

        const sidebar = find(f.root, (element) =>
          String(element.props.class).split(' ').includes('workspace-sidebar'),
        )!
        const collapse = find(
          sidebar,
          (element) => element.props['aria-label'] === '收起项目侧栏',
        )!
        const width = () =>
          (sidebar.props.style as Record<string, string>).width

        assert.equal(width(), '280px')

        const switcher = find(sidebar, (element) =>
          String(element.props['aria-label']).startsWith('切换 CLI'),
        )!

        await click(switcher)

        assert.ok(find(sidebar, (element) => element.props.role === 'menu'))

        assert.equal(f.activityRefreshes(), 1)

        await click(collapse)

        assert.notEqual(sidebar.style.display, 'none')

        assert.equal(width(), '0px')

        assert.equal(sidebar.props.inert, true)

        assert.ok(find(sidebar, (element) => element.text === '移动端项目'))

        assert.equal(switcher.props.disabled, true)

        assert.equal(
          find(sidebar, (element) => element.props.role === 'menu'),
          undefined,
        )

        context.mock.timers.tick(15000)

        assert.equal(f.activityRefreshes(), 1)

        await click(
          find(
            f.root,
            (element) => element.props['aria-label'] === '打开项目侧栏',
          )!,
        )

        assert.equal(width(), '280px')

        assert.equal(sidebar.props.inert, undefined)

        assert.equal(switcher.props.disabled, false)

        assert.equal(
          find(sidebar, (element) => element.props.role === 'menu'),
          undefined,
        )

        await click(switcher)

        assert.equal(f.activityRefreshes(), 2)

        context.mock.timers.tick(5000)

        assert.equal(f.activityRefreshes(), 3)
      } finally {
        f.app.unmount()
      }
    },
  )
}

test('App 可反复切换模式，顶部只保留当前入口，草稿和输入框保持原样', async (context) => {
  const f = fixture('app', context)

  /** 查找工作区当前节点。
   * @param label 按钮的无障碍标签。
   */
  const control = (label: string) =>
    find(f.root, (element) => element.props['aria-label'] === label)

  try {
    const composer = control('测试输入框选择项目')

    for (const useSystemBack of [false, true, false]) {
      await click(control('开启小R全能模式')!)

      assert.ok(!control('开启小R全能模式'))

      if (useSystemBack) {
        assert.equal(f.back(), true)

        await nextTick()
      } else {
        await click(control('返回基础模式')!)
      }

      assert.ok(!control('返回基础模式'))

      assert.ok(control('开启小R全能模式'))

      assert.ok(control('测试输入框选择项目') === composer)

      assert.equal(f.workspace.draft.value, '未发送草稿')
    }
  } finally {
    f.app.unmount()
  }
})

test('App 基础模式不渲染网速及容器，全能模式按宽度和监控状态显示实时网速', async (context) => {
  const f = fixture('app', context)
  const byClass = (name: string) =>
    find(f.root, (element) =>
      String(element.props.class).split(' ').includes(name),
    )
  const control = (label: string) =>
    find(f.root, (element) => element.props['aria-label'] === label)
  const assertNoTraffic = () => {
    for (const name of [
      'desktop-network',
      'desktop-network-down',
      'desktop-network-up',
      'desktop-network-indicator',
      'omni-header-leading',
      'omni-header-with-network',
    ]) {
      assert.equal(Boolean(byClass(name)), false, name)
    }
  }

  try {
    f.resourceEnabled.value = true

    f.memory.value = {
      totalBytes: 1000,
      availableBytes: 670,
      bandwidth: null,
      network: {
        downloadBytesPerSecond: 249,
        uploadBytesPerSecond: 168,
        receivedBytes: 2490,
        sentBytes: 1680,
      },
      updatedAt: f.metricsNow,
    }

    for (const width of [601, 820, 1200, 600, 360, 1024]) {
      f.viewportWidth.value = width

      f.mode.value = width >= 1100 ? 'expanded' : width >= 700 ? 'medium' : 'compact'

      await nextTick()

      assertNoTraffic()
      const header = byClass('workspace-header')!

      assert.ok(
        header.children.filter((item) => item.type !== '#comment').at(-1) ===
          byClass('header-actions'),
      )

      assert.ok(control('开启小R全能模式'))

      assert.ok(byClass('memory-symbol'))

      await click(control('开启小R全能模式')!)

      if (width > 600) {
        assert.equal(byClass('desktop-network-down')?.text, '↓ 249 B/s')

        assert.equal(byClass('desktop-network-up')?.text, '↑ 168 B/s')

        assert.ok(byClass('omni-header-with-network'))

        assert.ok(byClass('omni-device-link'))

        assert.ok(byClass('memory-symbol'))

        f.memory.value.network!.downloadBytesPerSecond = 512

        await nextTick()

        assert.equal(byClass('desktop-network-down')?.text, '↓ 512 B/s')

        f.resourceEnabled.value = false

        await nextTick()

        assertNoTraffic()

        f.resourceEnabled.value = true

        f.memory.value.network!.downloadBytesPerSecond = 249

        await nextTick()

        assert.equal(byClass('desktop-network-down')?.text, '↓ 249 B/s')
      } else {
        assertNoTraffic()
      }

      await click(control('返回基础模式')!)

      assertNoTraffic()

      assert.ok(control('开启小R全能模式'))

      assert.equal(f.workspace.draft.value, '未发送草稿')
    }
  } finally {
    f.app.unmount()
  }
})

test('App 缺少 Array.at 时带运行会话反复全能基础切换，底栏和电脑进展保持可用', async (context) => {
  const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'at')!

  Object.defineProperty(Array.prototype, 'at', {
    ...descriptor,
    value: undefined,
  })

  context.after(() => Object.defineProperty(Array.prototype, 'at', descriptor))
  const f = fixture('app', context, true, true)
  const group = f.workspace.projects.groups[0]

  const thread = group.threads[0]

  thread.running = true

  thread.turns = [
    {
      id: 'running-turn',
      status: 'inProgress',
      items: [],
      startedAt: Date.now(),
    },
  ]

  f.workspace.threads.current = thread

  group.runningThreadIds = [thread.id]

  f.workspace.projects.updateRunningProgress({
    projectId: group.id,
    threadId: thread.id,
    title: '电脑运行中的任务',
    text: '正在执行电脑命令',
    updatedAt: Date.now(),
  })
  const control = (label: string) =>
    find(f.root, (item) => item.props['aria-label'] === label)

  try {
    for (let index = 0; index < 4; index++) {
      await click(control('开启小R全能模式')!)

      assert.ok(control('打开设置'))

      assert.equal(control('打开设置')!.props['aria-disabled'], false)

      const progress = control('会话进展')!

      // App 转发的点击可以继续到祖先节点，不依赖 Web DOM 事件方法。
      for (
        let target: HostNode | null = progress;
        target;
        target = target.parent
      ) {
        const listener = target.props.onClick as
          ((event: object) => void) | undefined

        listener?.({})
      }

      await nextTick()

      assert.equal(progress.props['aria-expanded'], true)

      assert.ok(find(f.root, (item) => item.text === '电脑运行中的任务'))

      assert.ok(find(f.root, (item) => item.text === '正在执行电脑命令'))

      const main = find(f.root, (item) =>
        String(item.props.class).split(' ').includes('omni-native'),
      )

      assert.equal(
        (main?.props.style as Record<string, string>)?.['--omni-notice-top'],
        '111px',
      )

      assert.equal(
        find(f.root, (item) => item.props.class === 'omni-floating-dismiss'),
        undefined,
      )

      const chat = find(f.root, (item) =>
        String(item.props.class).split(' ').includes('chat-container'),
      )!

      await click(chat)

      assert.equal(progress.props['aria-expanded'], false)

      await click(control('返回基础模式')!)

      assert.ok(control('开启小R全能模式'))
    }

    assert.equal(f.workspace.draft.value, '未发送草稿')

    assert.deepEqual(group.runningThreadIds, [thread.id])
  } finally {
    f.app.unmount()
  }
})

test('App 项目会话随输入区高度更新底部留白', async (context) => {
  const f = fixture('app', context, true, true)
  const { projects, threads } = f.workspace
  const project = projects.groups[0]

  try {
    projects.selectProject(project.id)

    threads.current = project.threads[0]

    f.chatFrameBottom.value = 590

    await nextTick()

    await click(
      find(f.root, (item) => item.props['aria-label'] === '开启小R全能模式')!,
    )

    const main = find(f.root, (item) =>
      String(item.props.class).split(' ').includes('omni-native'),
    )!
    const overlap = () =>
      (main.props.style as Record<string, string>)['--omni-log-overlap']

    assert.equal(overlap(), '150px')

    f.chatFrameBottom.value = 500

    f.workspace.draft.value = '多行输入\n第二行\n第三行'

    await nextTick()

    assert.equal(overlap(), '240px')
  } finally {
    f.app.unmount()
  }
})

test('App 全能模式顶栏始终显示剩余额度，设备读数随折叠布局切换', async (context) => {
  const f = fixture('app', context)

  /** 按类名查找当前渲染的指标节点。
   * @param name 指标节点的类名。
   */
  const elementByClass = (name: string) =>
    find(f.root, (element) =>
      String(element.props.class).split(' ').includes(name),
    )

  try {
    f.workspace.usageAvailable.value = true

    const quotaBucket = {
      id: 'codex',
      name: 'codex',
      primary: {
        usedPercent: 62,
        windowDurationMins: 300,
        resetsAt: 1800000000,
      },
      secondary: null,
    }

    f.workspace.usage.update({ fetchedAt: 1, buckets: [quotaBucket] })

    f.resourceEnabled.value = true

    f.battery.value = {
      status: 'available',
      percent: 64,
      charging: false,
      pluggedIn: false,
      updatedAt: f.metricsNow,
    }

    f.temperature.value = {
      status: 'available',
      source: 'acpi',
      celsius: 52,
      sensors: [],
      alertCelsius: 60,
      recoveryCelsius: 55,
      updatedAt: f.metricsNow,
    }

    f.memory.value = {
      totalBytes: 1000,
      availableBytes: 590,
      bandwidth: null,
      network: null,
      updatedAt: f.metricsNow,
    }

    await nextTick()

    await click(elementByClass('omni-mode-entry')!)

    for (const name of [
      'quota-trigger',
      'battery-symbol',
      'thermometer-symbol',
      'memory-symbol',
    ]) {
      assert.ok(elementByClass(name), name)
    }

    for (const name of [
      'battery-percent',
      'temperature-value',
      'memory-usage',
    ]) {
      assert.equal(Boolean(elementByClass(name)), false, name)
    }

    const quota = elementByClass('quota-trigger')!
    const quotaReading = () => elementByClass('quota-percent')?.text

    assert.equal(quotaReading(), '38%')

    f.workspace.usage.update({
      fetchedAt: 2,
      buckets: [
        {
          ...quotaBucket,
          primary: { ...quotaBucket.primary, usedPercent: 100 },
        },
      ],
    })

    await nextTick()

    assert.equal(quotaReading(), '0%')

    await click(quota)

    assert.equal(quota.props['aria-expanded'], true)

    assert.ok(elementByClass('omni-quota-popover'))

    await click(quota)

    assert.equal(quota.props['aria-expanded'], false)

    assert.equal(elementByClass('omni-quota-popover'), undefined)

    const readings = {
      'battery-percent': '64%',
      'temperature-value': '52°C',
      'memory-usage': '41%',
    }

    for (const mode of ['medium', 'expanded', 'compact', 'expanded'] as const) {
      f.mode.value = mode

      await nextTick()

      assert.equal(quotaReading(), '0%')

      for (const [name, value] of Object.entries(readings)) {
        assert.equal(
          elementByClass(name)?.text,
          mode === 'compact' ? undefined : value,
          name,
        )
      }
    }

    await click(elementByClass('omni-back')!)

    assert.equal(quotaReading(), '0%')

    for (const [name, value] of Object.entries(readings)) {
      assert.equal(elementByClass(name)?.text, value, name)
    }
  } finally {
    f.app.unmount()
  }
})

test('全能模式检测到电脑未连接时自动打开连接弹窗', async (context) => {
  const f = fixture('app', context, false)

  try {
    await click(
      find(
        f.root,
        (element) => element.props['aria-label'] === '开启小R全能模式',
      )!,
    )

    await nextTick()

    assert.equal(f.connectionVisible.value, true)

    const dialog = find(
      f.root,
      (element) => element.props.id === 'test-connection-dialog',
    )

    assert.equal(dialog?.props['data-visible'], true)

    assert.equal(dialog?.props['data-restart-required'], false)
  } finally {
    f.app.unmount()
  }
})

test('Codex 已退出但电脑代理在线时弹出重启并连接入口', async (context) => {
  const f = fixture('app', context, true)

  try {
    f.workspace.connectionError.value = 'Codex 进程已退出，请重启电脑代理'

    await nextTick()

    assert.equal(f.connectionVisible.value, true)

    const dialog = find(
      f.root,
      (element) => element.props.id === 'test-connection-dialog',
    )

    assert.equal(dialog?.props['data-visible'], true)

    assert.equal(dialog?.props['data-restart-required'], true)
  } finally {
    f.app.unmount()
  }
})

test('App 抽屉快速关闭再打开不会被旧动画卸载，折叠切屏后清除遮罩', async (context) => {
  const f = fixture('app', context)

  try {
    const trigger = find(
      f.root,
      (element) => element.props['aria-label'] === '打开项目侧栏',
    )!

    await click(trigger)

    await click(trigger)

    await click(trigger)

    await new Promise((done) => setTimeout(done, 240))
    const sidebar = find(f.root, (element) =>
      String(element.props.class).split(' ').includes('workspace-sidebar'),
    )!

    assert.notEqual(sidebar.style.display, 'none')

    assert.ok(String(sidebar.props.class).includes('drawer-open'))

    assert.equal(sidebar.props.inert, undefined)

    f.mode.value = 'expanded'

    await nextTick()

    assert.equal(f.workspace.sidebarVisible.value, false)

    assert.equal(
      find(f.root, (element) =>
        String(element.props.class).includes('sidebar-backdrop'),
      ),
      undefined,
    )
  } finally {
    f.app.unmount()
  }
})

test('窄屏侧栏和遮罩使用明确的视口边界，侧栏位于普通弹层上方，不再依赖祖先 class 解除隐藏', () => {
  const path = new URL('../src/styles/codex.scss', import.meta.url)
  const style = compileStyle({
    source: readFileSync(path, 'utf8'),
    filename: path.pathname,
    id: 'drawer-layout',
    preprocessLang: 'scss',
  })

  assert.deepEqual(style.errors, [])
  const rules = new Map<string, Map<string, string>>()

  style.rawResult!.root.walkRules((rule) => {
    const declarations = new Map<string, string>()

    rule.walkDecls((declaration) => {
      declarations.set(declaration.prop, declaration.value)
    })

    rules.set(rule.selector, declarations)
  })
  const sidebar = rules.get('.compact .workspace-sidebar')!
  const mask = rules.get('.sidebar-backdrop')!

  assert.equal(sidebar.get('position'), 'fixed')

  assert.equal(sidebar.get('visibility'), undefined)

  assert.equal(sidebar.get('transform'), undefined)

  assert.equal(sidebar.get('top'), 'var(--safe-inset-top, 0px)')

  assert.equal(sidebar.get('bottom'), 'var(--safe-inset-bottom, 0px)')

  assert.equal(
    sidebar.get('left'),
    'calc(var(--safe-inset-left, 0px) - var(--sidebar-width))',
  )

  assert.equal(
    rules.get('.compact .workspace-sidebar.drawer-open')!.get('left'),
    'var(--safe-inset-left, 0px)',
  )

  assert.match(sidebar.get('transition')!, new RegExp('left 220ms'))

  assert.equal(sidebar.get('pointer-events'), 'none')

  assert.equal(
    rules.get('.compact .workspace-sidebar.drawer-open')!.get('pointer-events'),
    'auto',
  )

  assert.equal(mask.get('pointer-events'), 'none')

  assert.equal(
    rules.get('.sidebar-backdrop.is-visible')!.get('pointer-events'),
    'auto',
  )

  assert.ok(Number(rules.get('.workspace-header')!.get('z-index')) > 50)

  assert.equal(mask.get('position'), 'fixed')

  assert.ok(Number(sidebar.get('z-index')) > Number(mask.get('z-index')))

  assert.ok(Number(mask.get('z-index')) > 50)

  const desktopSidebar = rules.get('.workspace-sidebar')!
  const collapsedSidebar = rules.get('.sidebar-collapsed .workspace-sidebar')!

  assert.match(desktopSidebar.get('transition')!, new RegExp('width 220ms'))

  assert.equal(collapsedSidebar.get('visibility'), undefined)

  assert.equal(collapsedSidebar.get('pointer-events'), 'none')

  assert.equal(
    rules.get('.workspace-sidebar > .sidebar')!.get('width'),
    'var(--sidebar-width)',
  )
})
