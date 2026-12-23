import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, reactive, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'
import type { CliProvider } from '../src/services/cliProfiles'

/** 点击真实模板绑定的按钮。
 * @param element 内存渲染器中的目标按钮。
 */
async function click(element: HostNode) {
  await (element.props.onClick as () => unknown)()

  await nextTick()
}

for (const platform of ['h5', 'app'] as const) {
  test(
    platform +
      ' 左上角保留全部 CLI 和 API，下方只显示已登录模型且按来源直接选择',
    async () => {
      setActivePinia(createPinia())
      const mocks = {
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
        '@/composables/useOutsideDismiss': { useOutsideDismiss: () => {} },
      }
      const controls = compileComponent(
        new URL(
          '../src/components/ModelControls.vue',
          import.meta.url,
        ),
        mocks,
        { document: { getElementById: () => null } },
        platform,
      )
      const switcher = compileComponent(
        new URL(
          '../src/pages/workspace/components/connection/CliSwitcher.vue',
          import.meta.url,
        ),
        mocks,
        {},
        platform,
      )
      const state = reactive({
        model: 'first',
        disabled: false,
        authenticated: false,
        loading: true,
      })
      const api = 'api-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as const
      const connections = [
        {
          id: api,
          name: '我的 Opus',
          type: 'codex' as const,
          baseUrl: 'https://example.com',
          model: 'opus',
          keyConfigured: true,
        },
      ]
      const selections: CliProvider[] = []
      const modelSelections: [CliProvider, string][] = []
      const logins: CliProvider[] = []
      let refreshes = 0
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h('view', [
            h(
              'header',
              h(switcher, {
                provider: 'codex',
                providers: ['codex', 'codex2', 'grok', 'deepseek'],
                connections,
                canConfigure: true,
                disabled: state.disabled,
                authentication: {
                  codex: 'authenticated',
                  codex2: state.authenticated ? 'authenticated' : 'required',
                  grok: 'pending',
                  deepseek: 'authenticated',
                  deepseek: 'authenticated',
                },
                onSelect: (provider: CliProvider) => {
                  selections.push(provider)
                },
                onLogin: (provider: CliProvider) => {
                  logins.push(provider)
                },
              }),
            ),
            h(
              'footer',
              h(controls, {
                provider: 'codex',
                model: state.model,
                effort: '',
                fast: false,
                disabled: state.disabled,
                catalogLoading: state.loading,
                models: [
                  {
                    id: 'first',
                    name: 'Codex First',
                    efforts: [],
                    defaultEffort: '',
                    isDefault: true,
                  },
                ],
                catalog: [
                  {
                    provider: 'grok',
                    authentication: 'unavailable',
                    models: [],
                    error: 'Grok 初始化失败',
                  },
                  {
                    provider: api,
                    models: [
                      {
                        id: 'first',
                        name: 'API First',
                        efforts: [],
                        defaultEffort: '',
                        isDefault: true,
                      },
                    ],
                  },
                  {
                    provider: 'codex2',
                    authentication: state.authenticated
                      ? 'authenticated'
                      : 'required',
                    models: [
                      {
                        id: 'first',
                        name: 'Codex2 First',
                        efforts: [],
                        defaultEffort: '',
                        isDefault: true,
                      },
                    ],
                  },
                ],
                connections,
                onRefreshCatalog: () => {
                  refreshes++
                },
                onModel: (id: string) => {
                  state.model = id
                },
                onCatalogModel: (provider: CliProvider, id: string) => {
                  modelSelections.push([provider, id])
                },
              }),
            ),
          ]),
      })

      app.mount(root)

      try {
        const header = find(root, 'header')!
        const footer = find(root, 'footer')!

        await click(find(header, 'button')!)

        for (const name of ['Codex', 'Grok', 'Deep Code', '我的 Opus']) {
          assert.ok(
            find(
              header,
              (item) =>
                item.props.role === 'menuitemradio' &&
                item.children.some((child) => child.text === name),
            ),
          )
        }

        const codex2 = find(
          header,
          (item) =>
            item.props.role === 'menuitemradio' &&
            item.props['aria-label'] === 'Codex2',
        )!

        assert.ok(find(codex2, (item) => item.text === '需登录'))

        await click(codex2)

        assert.deepEqual(logins, ['codex2'])

        await click(find(header, 'button')!)

        await click(
          find(
            header,
            (item) =>
              item.props.role === 'menuitemradio' &&
              item.children.some((child) => child.text === '我的 Opus'),
          )!,
        )

        assert.deepEqual(selections, [api])

        await click(find(footer, 'button')!)

        assert.equal(refreshes, 1)

        assert.ok(
          find(
            footer,
            (item) =>
              item.props.role === 'status' && item.text === '正在获取模型…',
          ),
        )

        assert.ok(find(footer, (item) => item.text === 'Grok：Grok 初始化失败'))

        state.loading = false

        await nextTick()

        assert.equal(
          find(footer, (item) => item.props.role === 'status'),
          undefined,
        )

        assert.ok(find(footer, (item) => item.text === 'Codex First'))

        assert.ok(
          find(
            footer,
            (item) => item.props['aria-label'] === 'API First · 我的 Opus',
          ),
        )

        assert.equal(
          find(footer, (item) => item.text === 'Codex2 First'),
          undefined,
        )

        assert.equal(
          find(
            footer,
            (item) =>
              item.props.role === 'menuitemradio' ||
              item.text === '需登录' ||
              item.text === 'API接入管理',
          ),
          undefined,
          '输入区没有 CLI 或接入管理菜单',
        )

        state.authenticated = true

        await nextTick()

        const codex2Model = find(
          footer,
          (item) => item.props['aria-label'] === 'Codex2 First · Codex',
        )!

        assert.ok(codex2Model)

        await click(codex2Model)

        assert.deepEqual(
          modelSelections,
          [['codex2', 'first']],
          '相同模型 ID 保留各自接入来源',
        )

        assert.equal(
          find(footer, (item) => item.props.role === 'dialog'),
          undefined,
        )

        await click(find(header, 'button')!)

        const loggedCodex2 = find(
          header,
          (item) =>
            item.props.role === 'menuitemradio' &&
            item.props['aria-label'] === 'Codex2',
        )!

        assert.equal(
          find(loggedCodex2, (item) => item.text === '需登录'),
          undefined,
        )

        await click(loggedCodex2)

        assert.deepEqual(
          selections,
          [api, 'codex2'],
          '登录后仍保留左上角 CLI 切换入口',
        )

        state.disabled = true

        await nextTick()

        assert.equal(find(footer, 'button')!.props.disabled, true)
      } finally {
        app.unmount()
      }
    },
  )
}
