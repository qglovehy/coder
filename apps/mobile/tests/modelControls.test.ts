import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { parse, compileStyle } from '@vue/compiler-sfc'
import { h, nextTick, reactive, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'
import type { RemoteModelCatalogEntry } from '../src/types/protocol'
import type { CliProvider } from '../src/services/cliProfiles'
import type { ApiConnection } from '@coder/protocol/apiConnections'
import { defaultModelSettings } from '../src/services/modelSettings'
import {
  taskPickerModels,
  type ModelPickerOption,
} from '../src/services/taskModelPicker'

test('模型列表滚动条贴右边缘，内容保留横向留白，默认模型上方增加 4px', () => {
  const path = new URL('../src/components/ModelControls.vue', import.meta.url)
  const { descriptor } = parse(readFileSync(path, 'utf8'))
  const style = compileStyle({
    source: descriptor.styles[0].content,
    filename: path.pathname,
    id: 'model-list-layout',
    preprocessLang: 'scss',
  })

  assert.deepEqual(style.errors, [])
  const rules = new Map<string, Map<string, string>>()

  style.rawResult!.root.walkRules((rule) => {
    const declarations = new Map<string, string>()

    rule.walkDecls((declaration) => {
      declarations.set(declaration.prop, declaration.value)
    })

    const scope = rule.parent?.type === 'atrule' ? rule.parent.params + ' ' : ''

    rules.set(
      scope + rule.selector.replace(new RegExp('\\s+', 'g'), ' '),
      declarations,
    )
  })

  assert.equal(rules.get('.model-settings-panel')!.get('padding'), '10px 0')

  assert.equal(rules.get('.model-settings-controls')!.get('padding'), '0 10px')

  assert.equal(rules.get('.model-list')!.get('padding'), '4px 10px 0')

  assert.equal(rules.get('.model-list')!.get('overflow-y'), 'auto')

  assert.equal(rules.get('.model-settings-panel')!.get('overflow'), 'hidden')

  assert.equal(
    rules.get('(max-width: 699px) .model-settings-controls')!.get('padding'),
    '0 8px',
  )

  assert.equal(
    rules
      .get('(max-width: 699px) .prompt-choice-heading, .prompt-choice')!
      .get('min-height'),
    '40px',
  )
})

test('Deep Code 模型面板隐藏未提供的 Fast 和强度，显示 Deep Code 默认模型', async () => {
  const { root, state, app } = mountControls()

  try {
    state.provider = 'deepseek'

    state.models = [
      {
        id: 'deepseek-test',
        name: 'Deep Code Test',
        isDefault: true,
        efforts: [],
        defaultEffort: '',
      },
    ]

    state.model = 'deepseek-test'

    state.effort = ''

    await nextTick()

    await fire(find(root, 'button')!)

    assert.equal(
      find(root, (element) => element.props['aria-label'] === '开启 Fast 模式'),
      undefined,
    )

    assert.equal(find(root, 'slider'), undefined)

    assert.ok(
      find(
        root,
        (element) => element.props['aria-label'] === '恢复默认：Deep Code Test',
      ),
    )
  } finally {
    app.unmount()
  }
})

test('Codex K3 uses the shared real effort slider and omits placeholder strength for models without choices', async () => {
  const { root, state, app, emitted } = mountControls()

  try {
    state.provider = 'codex2'

    state.models = [
      {
        id: 'k3',
        name: 'K3-256k',
        isDefault: true,
        efforts: ['low', 'high', 'max'],
        defaultEffort: 'max',
      },
    ]

    state.model = 'k3'

    state.effort = 'max'

    await nextTick()

    await fire(find(root, 'button')!)

    assert.equal(find(root, 'slider')!.props.value, 1000)

    assert.equal(
      find(root, (element) => element.text === '默认强度'),
      undefined,
    )

    await fire(find(root, 'slider')!, 'onChange', 0)

    assert.deepEqual(emitted, ['low'])

    assert.equal(state.effort, 'low')

    state.models = [{ ...state.models[0], efforts: [], defaultEffort: '' }]

    state.effort = ''

    await nextTick()

    assert.equal(find(root, 'slider'), undefined)

    assert.equal(
      find(root, (element) => element.text === '此模型未提供强度设置'),
      undefined,
    )

    assert.ok(find(root, (element) => element.text === '模型'))
  } finally {
    app.unmount()
  }
})

/** 挂载真实模型控制组件，保留父级设置更新，仅替换窗口测量和图标。
 * @param platform 本次验证的条件编译平台。
 * @param onDismissBackdrop 外层面板收到的遮罩关闭回调。
 */
function mountControls(
  platform: 'h5' | 'app' = 'h5',
  onDismissBackdrop?: () => void,
) {
  setActivePinia(createPinia())

  const models: ModelPickerOption[] = [
    {
      id: 'gpt-6.1-sol',
      name: 'GPT-6.1 Sol',
      isDefault: true,
      defaultEffort: 'medium',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      fastServiceTier: 'priority',
    },
    {
      id: 'gpt-6-luna',
      name: 'GPT-6 Luna',
      isDefault: false,
      defaultEffort: 'medium',
      efforts: ['low', 'medium', 'high'],
    },
  ]
  const state = reactive({
    provider: 'codex' as CliProvider,
    models,
    model: 'gpt-6.1-sol',
    effort: 'medium',
    fast: false,
    busy: false,
    disabled: false,
    promptChoices: undefined as { id: string; name: string }[] | undefined,
    promptCategory: '',
    defaultPromptCategory: '',
    catalogLoading: false,
    catalogError: '',
    catalog: [] as RemoteModelCatalogEntry[],
    connections: [] as ApiConnection[],
    selectionOnly: false,
  })
  const emitted: string[] = []
  const selectedProviders: [CliProvider, string | undefined][] = []
  const component = compileComponent(
    new URL('../src/components/ModelControls.vue', import.meta.url),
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
            props.visible ? h('view', slots.default?.() as []) : null,
      },
      '@/composables/usePopoverPosition': {
        usePopoverPosition: () => ({ anchorId: 'anchor', style: ref({}) }),
      },
      '@/composables/useOutsideDismiss': {
        useOutsideDismiss: () => undefined,
      },
    },
    { document: { getElementById: () => null } },
    platform,
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        ...state,
        onEffort: (value: string) => {
          emitted.push(value)

          state.effort = value
        },
        onFast: (value: boolean) => {
          state.fast = value
        },
        onModel: (value: string) => {
          state.model = value
        },
        onDismissBackdrop,
        onCatalogModel: (provider: CliProvider, model?: string) => {
          selectedProviders.push([provider, model])
        },
        onReset: () => {
          const defaults = defaultModelSettings(state.models, state.provider)!

          state.model = defaults.modelId

          state.effort = defaults.effort

          state.fast = false
        },
      }),
  })

  app.mount(root)

  return { root, state, emitted, selectedProviders, app }
}

test('模型菜单按接入类型展示当前与其他来源，任务选择器沿用同样分组', async () => {
  const { root, state, selectedProviders, app } = mountControls()
  const local = 'api-0123456789abcdef0123456789abcdef'
  const api = 'api-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const localModel = {
    ...state.models[0],
    id: 'local-qwen',
    name: 'Qwen 本地模型',
    source: local,
  } as const
  const apiModel = {
    ...state.models[0],
    id: 'api-qwen',
    name: 'Qwen API 模型',
    source: api,
  } as const

  try {
    state.connections = [
      {
        id: local,
        name: '本地 Qwen',
        type: 'codex',
        kind: 'local',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: localModel.id,
        keyConfigured: false,
      },
      {
        id: api,
        name: '远程 Qwen',
        type: 'codex',
        baseUrl: 'https://example.com',
        model: apiModel.id,
        keyConfigured: true,
      },
    ]

    state.provider = local

    state.models = [localModel]

    state.catalog = [
      { provider: api, authentication: 'authenticated', models: [apiModel] },
    ]

    await nextTick()

    await fire(find(root, 'button')!)
    const localGroup = find(
      root,
      (element) => element.props['aria-label'] === '本地模型',
    )!
    const apiGroup = find(
      root,
      (element) => element.props['aria-label'] === 'API 接入',
    )!

    assert.ok(find(localGroup, (element) => element.text === localModel.name))

    assert.ok(find(apiGroup, (element) => element.text === apiModel.name))

    await fire(find(apiGroup, 'button')!)

    assert.deepEqual(selectedProviders, [[api, apiModel.id]])

    state.selectionOnly = true

    state.models = [localModel, apiModel]

    state.catalog = []

    await nextTick()

    await fire(find(root, 'button')!)
    const taskGroup = find(
      root,
      (element) => element.props['aria-label'] === '本地模型',
    )!

    await fire(find(taskGroup, 'button')!)

    assert.equal(state.model, localModel.id)
  } finally {
    app.unmount()
  }
})

test('模型菜单将会话选择和管理入口统一称为智能体', async () => {
  const { root, state, app } = mountControls()

  try {
    state.promptChoices = [
      { id: 'prompt-default', name: 'AI 全栈' },
      { id: 'prompt-english', name: '学英语' },
    ]

    state.defaultPromptCategory = 'prompt-default'

    state.promptCategory = 'prompt-default'

    await nextTick()

    await fire(find(root, 'button')!)
    const heading = find(
      root,
      (element) => element.props.class === 'prompt-choice-heading',
    )

    assert.equal(heading?.children[0]?.text, '智能体')

    assert.ok(
      find(heading!, (element) => element.props['aria-label'] === '管理智能体'),
    )
    const defaultRow = find(
      root,
      (element) => element.props.class === 'prompt-choice-copy',
    )!

    assert.equal(defaultRow.parent?.props['aria-pressed'], false)

    assert.ok(find(defaultRow, (element) => element.text === 'AI 全栈'))

    const fullStack = find(
      root,
      (element) =>
        element.props.class === 'prompt-choice-name' &&
        element.text === 'AI 全栈',
    )!

    assert.equal(fullStack.parent?.props['aria-pressed'], true)

    state.promptCategory = ''

    await nextTick()

    assert.equal(defaultRow.parent?.props['aria-pressed'], true)

    assert.equal(fullStack.parent?.props['aria-pressed'], false)
  } finally {
    app.unmount()
  }
})

test('右侧智能体列表会勾选实际指定的智能体，即使它也是全局默认', async () => {
  const root = node('root')
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/sidebar/PromptChoices.vue',
      import.meta.url,
    ),
  )
  const selected = ref('ai-full-stack')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        promptCategory: selected.value,
        defaultPromptCategory: 'ai-full-stack',
        promptChoices: [{ id: 'ai-full-stack', name: 'AI全栈' }],
      }),
  })

  app.mount(root)

  try {
    const rows = root.children[0].children.filter(
      ({ type }) => type === 'button',
    )

    assert.deepEqual(
      rows.map(({ props }) => props['aria-pressed']),
      [false, true],
    )

    selected.value = ''

    await nextTick()

    assert.deepEqual(
      rows.map(({ props }) => props['aria-pressed']),
      [true, false],
    )
  } finally {
    app.unmount()
  }
})

test('模型目录可直接启动尚未运行的 Codex 接入', async () => {
  const { root, state, selectedProviders, app } = mountControls()

  try {
    state.catalog = [{ provider: 'codex2', models: [], dormant: true }]

    await nextTick()

    await fire(find(root, 'button')!)
    const option = find(
      root,
      (element) =>
        element.type === 'button' &&
        Boolean(find(element, (child) => child.text === '启动并加载模型')),
    )!

    await fire(option)

    assert.deepEqual(selectedProviders, [['codex2', undefined]])
  } finally {
    app.unmount()
  }
})

test('共用模型菜单将任务模型名称和接入分开显示，选择时保留完整标识', async () => {
  const { root, state, app } = mountControls()
  const api = 'api-0123456789abcdef0123456789abcdef'
  const id = api + ':MiniMax-M4'

  try {
    state.models = taskPickerModels([
      { id, label: 'MiniMax 接入 · MiniMax-M4' },
      { id: 'cli:codex2:model', label: 'Model · Codex2' },
      { id: '', label: '跟随默认模型' },
    ])

    state.model = id

    await nextTick()
    const trigger = find(root, 'button')!

    assert.ok(find(trigger, (element) => element.text === 'MiniMax-M4'))

    await fire(trigger)
    const option = find(
      root,
      (element) =>
        element.type === 'button' &&
        String(element.props.class).includes('model-option') &&
        element.children.some(({ text }) => text === 'MiniMax-M4'),
    )!

    assert.equal(option.props['aria-pressed'], true)

    assert.equal(
      find(option, (item) => item.props.class === 'model-source')?.text,
      'MiniMax 接入',
    )

    const cliSource = find(
      root,
      (item) => item.props.class === 'model-source' && item.text === 'Codex',
    )!

    assert.ok(find(cliSource.parent!, (element) => element.text === 'Model'))

    await fire(cliSource.parent!)

    assert.equal(state.model, 'cli:codex2:model')
  } finally {
    app.unmount()
  }
})

for (const platform of ['h5', 'app'] as const) {
  test(
    platform +
      ' 模型目录加载时提示检查，失败时显示未选择，恢复后使用真实名称和能力',
    async () => {
      const { root, state, app } = mountControls(platform)
      const catalog = [...state.models]

      try {
        state.models = []

        state.catalogLoading = true

        await nextTick()
        const trigger = find(root, 'button')!

        assert.ok(find(trigger, (element) => element.text === '正在检查模型…'))

        assert.equal(trigger.props['aria-label'], '模型设置 · 正在检查模型…')

        await fire(trigger)

        assert.ok(find(root, (element) => element.text === '正在获取模型…'))

        assert.equal(find(root, 'slider'), undefined)

        state.catalogLoading = false

        state.catalogError = '模型读取失败'

        await nextTick()

        assert.ok(find(trigger, (element) => element.text === '未选择模型'))

        assert.ok(find(root, (element) => element.text === '模型读取失败'))

        state.models = catalog

        state.catalogError = ''

        await nextTick()

        assert.ok(find(trigger, (element) => element.text === 'GPT-6.1 Sol'))

        assert.equal(trigger.props['aria-label'], '模型设置 · GPT-6.1 Sol · 中')

        assert.equal(find(root, 'slider')?.props.value, 200)

        assert.equal(state.model, 'gpt-6.1-sol')

        assert.equal(
          find(root, (element) => element.text === '模型读取失败'),
          undefined,
        )
      } finally {
        app.unmount()
      }
    },
  )

  test(
    platform + ' 模型退出或删除后显示未选择，保留原值直到用户明确选择',
    async () => {
      const { root, state, app } = mountControls(platform)

      try {
        state.model = 'gpt-custom'

        await nextTick()
        const trigger = find(root, 'button')!

        assert.ok(find(trigger, (element) => element.text === '未选择模型'))

        assert.equal(trigger.props['aria-label'], '模型设置 · 未选择模型')

        assert.equal(
          find(root, (element) => element.text === 'gpt-custom'),
          undefined,
        )

        await fire(trigger)

        assert.equal(find(root, 'slider'), undefined)

        assert.equal(state.model, 'gpt-custom')

        state.models = []

        state.model = ''

        await nextTick()

        assert.ok(find(trigger, (element) => element.text === '未选择模型'))

        assert.equal(trigger.props['aria-label'], '模型设置 · 未选择模型')

        assert.equal(find(root, 'slider'), undefined)

        state.models = [
          {
            id: 'local',
            name: '本地模型',
            efforts: [],
            defaultEffort: '',
            isDefault: true,
          },
        ]

        await nextTick()

        await fire(
          find(
            root,
            (element) =>
              element.type === 'button' &&
              Boolean(find(element, (child) => child.text === '本地模型')),
          )!,
        )

        assert.equal(state.model, 'local')

        assert.ok(find(trigger, (element) => element.text === '本地模型'))
      } finally {
        app.unmount()
      }
    },
  )

  test(platform + ' GPT API 默认文案与恢复默认操作均使用高档位', async () => {
    const f = mountControls(platform)

    try {
      f.state.provider = 'api-0123456789abcdef0123456789abcdef'

      f.state.models[0].defaultEffort = 'low'

      f.state.effort = 'low'

      f.state.fast = true

      await nextTick()

      await fire(find(f.root, 'button')!)

      assert.ok(
        find(
          f.root,
          (element) => element.text === 'GPT-6.1 Sol · 高 · 普通速度',
        ),
      )

      assert.equal(
        find(
          f.root,
          (element) => element.text === 'GPT-6.1 Sol · 低 · 普通速度',
        ),
        undefined,
      )

      await fire(
        find(
          f.root,
          (element) =>
            element.props['aria-label'] ===
            '恢复默认：GPT-6.1 Sol · 高 · 普通速度',
        )!,
      )

      assert.equal(f.state.effort, 'high')

      assert.equal(f.state.fast, false)

      assert.equal(find(f.root, 'slider')?.props.value, 400)
    } finally {
      f.app.unmount()
    }
  })

  test(
    platform + ' 模型列表独立滚动，顶部模型和档位控制保持在列表外',
    async () => {
      const { root, state, app } = mountControls(platform)

      try {
        state.models.push(
          ...Array.from({ length: 40 }, (_, index) => ({
            ...state.models[1],
            id: 'gpt-extra-' + index,
            name: 'GPT Extra ' + index,
          })),
        )

        await fire(find(root, 'button')!)
        const panel = find(root, (element) => element.props.role === 'dialog')!
        const modelPane = find(
          panel,
          (element) => element.props.class === 'model-choice-pane',
        )!
        const list = find(
          modelPane,
          (element) => element.props.class === 'model-list',
        )!
        const controls = find(
          modelPane,
          (element) => element.props.class === 'model-settings-controls',
        )!

        assert.ok(list.parent === modelPane)

        assert.ok(controls.parent === modelPane)

        assert.equal(
          (panel.props.style as { overflowY: string }).overflowY,
          'hidden',
        )

        assert.ok(find(controls, 'slider'))

        assert.equal(find(list, 'slider'), undefined)

        assert.ok(find(list, (element) => element.text === '默认'))

        assert.ok(find(list, (element) => element.text === 'GPT Extra 39'))

        assert.equal(
          find(panel, (element) => element.text === '选择模型'),
          undefined,
        )

        await fire(find(controls, 'slider')!, 'onChange', 400)

        assert.equal(state.effort, 'high')
      } finally {
        app.unmount()
      }
    },
  )

  test(
    platform + ' Codex2、Codex3 保留模型默认值、推理强度与 Fast 的完整操作',
    async () => {
      const f = mountControls(platform)

      try {
        f.state.provider = 'codex3'

        await nextTick()

        await fire(find(f.root, 'button')!)

        await fire(find(f.root, 'slider')!, 'onChange', 800)

        assert.equal(f.state.effort, 'max')

        await fire(
          find(
            f.root,
            (element) => element.props['aria-label'] === '开启 Fast 模式',
          )!,
        )

        assert.equal(f.state.fast, true)

        await fire(
          find(
            f.root,
            (element) =>
              element.props['aria-label'] ===
              '恢复默认：GPT-6.1 Sol、高强度、关闭 Fast',
          )!,
        )

        assert.equal(f.state.model, 'gpt-6.1-sol')

        assert.equal(f.state.effort, 'high')

        assert.equal(f.state.fast, false)
      } finally {
        f.app.unmount()
      }
    },
  )

  test(
    platform + ' 长模型名称入口缩短显示，完整名称和提交标识保留，支持主动关闭',
    async () => {
      const f = mountControls(platform)

      try {
        f.state.provider = 'deepseek'

        f.state.models = [
          {
            id: 'deepseek-v4-flash',
            name: 'DeepSeek-V4.1-Flash',
            isDefault: true,
            efforts: ['low', 'high'],
            defaultEffort: 'high',
          },
        ]

        f.state.model = 'deepseek-v4-flash'

        await nextTick()
        const trigger = find(f.root, 'button')!

        assert.ok(find(trigger, (element) => element.text === 'V4.1 Flash'))

        assert.match(
          String(trigger.props['aria-label']),
          new RegExp('DeepSeek-V4.1-Flash'),
        )

        await fire(trigger)

        assert.ok(
          find(f.root, (element) => element.text === 'DeepSeek-V4.1-Flash'),
        )

        await fire(
          find(
            f.root,
            (element) => element.props.class === 'model-settings-dismiss',
          )!,
        )

        assert.equal(trigger.props['aria-expanded'], false)

        assert.equal(f.state.model, 'deepseek-v4-flash')
      } finally {
        f.app.unmount()
      }
    },
  )
}

/** 调用实际模板绑定的事件处理器。
 * @param element 触发事件的内存节点。
 * @param name Vue 事件属性名称。
 * @param value 平台 slider 的连续位置。
 */
async function fire(element: HostNode, name = 'onClick', value?: number) {
  const handler = element.props[name] as (event: unknown) => unknown

  await handler({ detail: { value } })

  await nextTick()
}

test('滑块连续预览但不保存，松手只提交一次并吸附；同档位和边界位置正确', async () => {
  const { root, emitted, state, app } = mountControls()

  assert.equal(
    find(root, (element) => element.text === 'GPT-6.1 Sol')?.type,
    'text',
  )

  assert.equal(find(root, (element) => element.text === '中')?.type, 'text')

  assert.equal(
    String(find(root, 'button')?.props.class).includes('is-open'),
    false,
  )

  await fire(find(root, 'button')!)
  const slider = find(root, 'slider')!

  assert.equal(slider.props.value, 200)

  assert.equal(slider.props.max, 1000)

  for (const value of [410, 421, 435, 452, 470, 618]) {
    await fire(slider, 'onChanging', value)

    assert.equal(slider.props.value, value)
  }

  assert.equal(state.effort, 'medium')

  assert.deepEqual(emitted, [])

  assert.equal(slider.props['aria-valuetext'], '极高')

  await fire(slider, 'onChange', 618)

  assert.equal(state.effort, 'xhigh')

  assert.deepEqual(emitted, ['xhigh'])

  assert.equal(slider.props.value, 600)

  await fire(slider, 'onChange', 625)

  assert.equal(slider.props.value, 600)

  assert.deepEqual(emitted, ['xhigh'])

  await fire(slider, 'onChange', 2000)

  assert.equal(state.effort, 'ultra')

  assert.equal(slider.props.value, 1000)

  const track = find(root, (element) => element.props.role === 'slider')!

  ;(track.props.onKeydown as (event: unknown) => void)({
    key: 'ArrowLeft',
    preventDefault: () => undefined,
  })

  await nextTick()

  assert.equal(state.effort, 'max')

  assert.equal(slider.props.value, 800)

  await fire(slider, 'onChanging', Number.NaN)

  assert.equal(slider.props.value, 800)

  app.unmount()
})

test('实际按钮切换 Fast、模型目录和默认设置；关闭弹层取消未提交预览', async () => {
  const { root, state, emitted, app } = mountControls()

  await fire(find(root, 'button')!)

  await fire(
    find(root, (element) => element.props['aria-label'] === '开启 Fast 模式')!,
  )

  assert.equal(state.fast, true)

  await fire(find(root, 'slider')!, 'onChanging', 800)

  await fire(find(root, 'button')!)

  await fire(find(root, 'button')!)

  assert.equal(find(root, 'slider')?.props.value, 200)

  assert.deepEqual(emitted, [])

  assert.equal(
    find(root, (element) => element.text === '选择模型'),
    undefined,
  )

  await fire(
    find(
      root,
      (element) =>
        element.type === 'button' &&
        element.children.some((child) => child.text === 'GPT-6 Luna'),
    )!,
  )

  assert.equal(state.model, 'gpt-6-luna')

  assert.equal(find(root, 'slider')?.props.value, 500)

  assert.equal(
    find(root, (element) => element.props['aria-label'] === '关闭 Fast 模式')
      ?.props.disabled,
    true,
  )

  await fire(
    find(
      root,
      (element) =>
        element.props['aria-label'] ===
        '恢复默认：GPT-6.1 Sol、高强度、关闭 Fast',
    )!,
  )

  assert.equal(state.model, 'gpt-6.1-sol')

  assert.equal(state.effort, 'high')

  assert.equal(state.fast, false)

  assert.equal(find(root, 'slider')?.props.value, 400)

  state.disabled = true

  await nextTick()

  assert.equal(find(root, 'slider'), undefined)

  app.unmount()
})

test('App 模型遮罩点击关闭面板并通知外层，模型面板内操作保留弹窗', async (context) => {
  let dismissed = 0
  const { root, app } = mountControls('app', () => dismissed++)

  context.after(() => app.unmount())

  await fire(find(root, 'button')!)

  await fire(
    find(root, (element) => element.props['aria-label'] === '开启 Fast 模式')!,
  )

  assert.equal(dismissed, 0)

  assert.ok(find(root, 'slider'))

  await fire(find(root, (element) => element.props.id === 'anchor-backdrop')!)

  assert.equal(dismissed, 1)

  assert.equal(find(root, 'slider'), undefined)
})

test('任务执行期间可切换模型、强度和 Fast', async () => {
  const { root, state, app } = mountControls()

  try {
    state.busy = true

    await nextTick()
    const trigger = find(root, 'button')!

    assert.equal(trigger.props.disabled, false)

    assert.equal(trigger.props['data-tooltip'], '下一轮使用所选模型')

    await fire(trigger)

    await fire(find(root, 'slider')!, 'onChange', 800)

    assert.equal(state.effort, 'max')

    await fire(
      find(
        root,
        (element) => element.props['aria-label'] === '开启 Fast 模式',
      )!,
    )

    assert.equal(state.fast, true)

    assert.equal(
      find(root, (element) => element.text === '选择模型'),
      undefined,
    )

    await fire(
      find(
        root,
        (element) =>
          element.type === 'button' &&
          element.children.some((child) => child.text === 'GPT-6 Luna'),
      )!,
    )

    assert.equal(state.model, 'gpt-6-luna')

    assert.equal(state.busy, true)
  } finally {
    app.unmount()
  }
})

test('Grok 沿用同一模型弹窗，仅显示真实强度；没有 Fast 的模型隐藏开关，恢复 Grok 默认值', async () => {
  const { root, state, app } = mountControls()

  try {
    state.provider = 'grok'

    state.models = [
      {
        id: 'default',
        name: 'Grok 默认',
        isDefault: true,
        efforts: ['low', 'high'],
        defaultEffort: 'high',
      },
      {
        id: 'sonnet',
        name: 'Sonnet',
        isDefault: false,
        efforts: [],
        defaultEffort: '',
      },
    ]

    state.model = 'default'

    state.effort = 'high'

    await nextTick()

    await fire(find(root, 'button')!)

    assert.equal(
      find(root, (element) => element.props['aria-label'] === '开启 Fast 模式'),
      undefined,
    )

    assert.equal(find(root, 'slider')!.props.value, 1000)

    assert.equal(
      find(root, (element) => element.text === '选择模型'),
      undefined,
    )

    assert.equal(
      find(root, (element) => element.text === 'GPT-6.1 Sol · 高 · 普通速度'),
      undefined,
    )

    assert.ok(find(root, (element) => element.text === 'Grok 默认 · 高'))

    await fire(
      find(
        root,
        (element) =>
          element.type === 'button' &&
          element.children.some((child) => child.text === 'Sonnet'),
      )!,
    )

    state.effort = ''

    await nextTick()

    assert.equal(find(root, 'slider'), undefined)

    assert.equal(
      find(root, (element) => element.text === '此模型未提供强度设置'),
      undefined,
    )

    assert.ok(find(root, (element) => element.text === '模型'))

    await fire(
      find(
        root,
        (element) =>
          typeof element.props['aria-label'] === 'string' &&
          element.props['aria-label'].startsWith('恢复默认：Grok'),
      )!,
    )

    assert.equal(state.model, 'default')

    assert.equal(state.effort, 'high')

    assert.equal(state.fast, false)
  } finally {
    app.unmount()
  }
})
