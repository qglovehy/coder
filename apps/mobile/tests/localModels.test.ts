import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'
import type { ApiConnection } from '@coder/protocol/apiConnections'

/** 触发真实模板的点击回调并刷新视图。
 * @param element 可交互节点。
 */
async function click(element: HostNode) {
  await (element.props.onClick as () => unknown)()

  await nextTick()
}

for (const platform of ['h5', 'app'] as const) {
  test(
    platform + ' 独立本地弹窗读取多模型、空密钥保存并使用、编辑删除和关闭清理',
    async () => {
      const saved: Record<string, unknown>[] = []
      const used: string[] = []
      const id = ('api-' + 'a'.repeat(32)) as `api-${string}`
      const local: ApiConnection = {
        id,
        kind: 'local',
        type: 'codex',
        localProtocol: 'chat_completions',
        name: '本机',
        model: 'qwen:8b',
        baseUrl: 'http://localhost:11434/v1',
        contextWindow: 24576,
        keyConfigured: false,
      }
      const state = {
        localVisible: ref(true),
        saving: ref(false),
        loading: ref(false),
        error: ref(''),
        connections: ref<ApiConnection[]>([
          local,
          {
            ...local,
            kind: undefined,
            id: ('api-' + 'b'.repeat(32)) as `api-${string}`,
            name: '云端模型',
          },
        ]),
        clearError: () => {},
        closeLocal: () => {
          state.localVisible.value = false
        },
        save: async (value: Record<string, unknown>) => {
          saved.push(value)

          return { id }
        },
        remove: async () => {
          state.connections.value = []
        },
        readLocalModels: async () => ({ models: ['qwen:8b', 'qwen:14b'] }),
      }
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/settings/LocalModelsDialog.vue',
          import.meta.url,
        ),
        {
          '@/components/AppFormDialog.vue': {
            props: ['visible'],
            setup:
              (
                props: { visible: boolean },
                { slots }: { slots: { default: () => []; footer: () => [] } },
              ) =>
              () =>
                props.visible
                  ? h('view', [...slots.default(), ...slots.footer()])
                  : null,
          },
          '@/components/AppSelect.vue': {
            props: ['options', 'modelValue'],
            emits: ['update:modelValue'],
            setup:
              (
                _props: unknown,
                { emit }: { emit: (name: string, value: string) => void },
              ) =>
              () =>
                h(
                  'button',
                  { onClick: () => emit('update:modelValue', 'qwen:14b') },
                  '选择qwen:14b',
                ),
          },
          '@/components/AppIcon.vue': { render: () => null },
          '@/services/message': { message: { success: () => {} } },
          '@/services/dialog': { showDialog: async () => ({ confirm: true }) },
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            state,
            activeProvider: 'codex',
            onUse: (value: string) => used.push(value),
          }),
      })

      app.mount(root)

      try {
        const input = (label: string) =>
          find(
            root,
            (item) =>
              item.type === 'input' && item.props['aria-label'] === label,
          )!
        const button = (text: string) =>
          find(
            root,
            (item) =>
              item.type === 'button' &&
              (item.text.trim() === text ||
                item.children.some((child) => child.text.trim() === text)),
          )!
        const enter = async (label: string, value: string) => {
          const change = input(label).props.onInput as (event: unknown) => void

          change({
            detail: { value },
          })

          await nextTick()
        }

        assert.equal(
          find(root, (item) => item.text === '云端模型'),
          undefined,
        )

        assert.equal(input('服务地址').props.value, 'http://127.0.0.1:11434/v1')

        assert.equal(input('上下文窗口（Token）').props.value, '262144')

        await enter('接入名称', '本机模型')

        await click(button('读取可用模型'))

        assert.equal(
          find(root, (item) => item.props.class === 'primary-button')!.props
            .disabled,
          true,
          '多个模型不应替用户猜选，未选择时不能保存',
        )

        await click(button('选择qwen:14b'))

        assert.equal(
          find(root, (item) => item.props.class === 'primary-button')!.props
            .disabled,
          false,
        )

        await click(
          find(root, (item) => item.props.class === 'primary-button')!,
        )

        assert.equal(saved[0].kind, 'local')

        assert.equal(saved[0].apiKey, '')

        assert.equal(saved[0].model, 'qwen:14b')

        assert.equal(saved[0].contextWindow, 262144)

        assert.deepEqual(used, [id])

        assert.equal(state.localVisible.value, false)

        state.localVisible.value = true

        await nextTick()

        await click(
          find(root, (item) => item.props['aria-label'] === '编辑本机')!,
        )

        assert.equal(input('上下文窗口（Token）').props.value, '24576')

        await enter('API Key（可选）', 'secret')

        await click(button('关闭'))

        state.localVisible.value = true

        await nextTick()

        assert.equal(input('API Key（可选）').props.value, '')

        assert.equal(input('上下文窗口（Token）').props.value, '262144')

        state.connections.value = [{ ...local, contextWindow: undefined }]

        await nextTick()

        await click(
          find(root, (item) => item.props['aria-label'] === '编辑本机')!,
        )

        assert.equal(input('上下文窗口（Token）').props.value, '32768')

        await click(
          find(root, (item) => item.props['aria-label'] === '删除本机')!,
        )

        assert.equal(state.connections.value.length, 0)
      } finally {
        app.unmount()
      }
    },
  )
}

test('本地模型读取迟到结果不会覆盖已经更换的地址', async () => {
  let finish!: (value: { models: string[] }) => void
  const state = {
    localVisible: ref(true),
    saving: ref(false),
    loading: ref(false),
    error: ref(''),
    connections: ref([]),
    clearError: () => {},
    readLocalModels: () =>
      new Promise<{ models: string[] }>((resolve) => {
        finish = resolve
      }),
  }
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/settings/LocalModelsDialog.vue',
      import.meta.url,
    ),
    {
      '@/components/AppFormDialog.vue': {
        setup:
          (_props: unknown, { slots }: { slots: { default: () => [] } }) =>
          () =>
            h('view', slots.default()),
      },
      '@/components/AppSelect.vue': { render: () => null },
      '@/components/AppIcon.vue': { render: () => null },
      '@/services/message': { message: {} },
      '@/services/dialog': {},
    },
    {},
    'h5',
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () => h(component, { state, activeProvider: 'codex' }),
  })

  app.mount(root)

  try {
    const button = find(
      root,
      (item) => item.type === 'button' && item.text === '读取可用模型',
    )!
    const pending = (button.props.onClick as () => Promise<void>)()
    const input = find(
      root,
      (item) =>
        item.type === 'input' && item.props['aria-label'] === '服务地址',
    )!

    ;(input.props.onInput as (event: unknown) => void)({
      detail: { value: 'http://localhost:1234/v1' },
    })

    finish({ models: ['stale-model'] })

    await pending

    await nextTick()

    assert.equal(
      find(root, (item) => item.props.role === 'status'),
      undefined,
    )
  } finally {
    app.unmount()
  }
})
