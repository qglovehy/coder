import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, h, nextTick, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useApiConnectionsStore } from '../src/store/apiConnections'
import { transport } from '../src/services/transport'
import { useApiConnections } from '../src/composables/useApiConnections'
import { normalizePreferences } from '../src/plugins/persist'
import { usePreferencesStore } from '../src/store/preferences'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'
import {
  apiCliTypes,
  type ApiConnection,
  type ApiProvider,
} from '@coder/protocol/apiConnections'
import type { CliUpdateStatus } from '@coder/protocol/cliUpdates'

const id: ApiProvider = ('api-' + 'a'.repeat(32)) as ApiProvider
const entry: ApiConnection = {
  id,
  name: 'Opus',
  type: 'codex',
  baseUrl: 'https://example.com',
  model: 'gpt-test',
  usageUrl: '/v1/usage',
  keyConfigured: true,
}

/** 等待网络替身和 Vue 状态变更完成。 */
async function flush() {
  await new Promise<void>((resolve) => setImmediate(resolve))

  await nextTick()
}

test('接入配置仅通过认证连接保存，拒绝重复提交，切换电脑丢弃迟到响应', async (context) => {
  const pinia = createPinia()

  setActivePinia(pinia)

  transport.status.value = 'disconnected'
  let resolveSave!: (value: unknown) => void
  const calls: { action: string; payload?: unknown }[] = []

  context.mock.method(
    transport,
    'request',
    async (action: string, payload?: unknown) => {
      calls.push({ action, payload })

      if (action === 'device.status') {
        return { capabilities: ['api.connections'] }
      }

      if (action === 'api.save') {
        return new Promise((resolve) => {
          resolveSave = resolve
        })
      }

      return { revision: 4, connections: [entry] }
    },
  )
  const scope = effectScope()
  const state = scope.run(() => useApiConnections())!

  context.after(() => {
    scope.stop()

    useApiConnectionsStore(pinia).$dispose()

    transport.status.value = 'disconnected'
  })

  assert.equal(calls.length, 0)

  transport.status.value = 'connected'

  await flush()

  assert.equal(state.supported.value, true)

  assert.deepEqual(state.connections.value, [entry])
  const saving = state.save({ name: 'Second', apiKey: 'fixture-secret' })

  await assert.rejects(
    state.save({ name: 'Duplicate', apiKey: 'fixture-secret' }),
    new RegExp('请等待'),
  )

  assert.deepEqual(calls.at(-1), {
    action: 'api.save',
    payload: { name: 'Second', apiKey: 'fixture-secret', revision: 4 },
  })

  state.visible.value = true

  transport.status.value = 'disconnected'

  await flush()

  resolveSave({ revision: 5, connections: [entry], id })

  await assert.rejects(saving, new RegExp('连接已变化'))

  assert.equal(state.visible.value, false)

  assert.deepEqual(state.connections.value, [])

  assert.equal(state.saving.value, false)
})

test('每个 Key 的模型偏好与同 ID 会话独立，刷新恢复且不持久化密钥', () => {
  setActivePinia(createPinia())
  const preferences = usePreferencesStore()

  preferences.agentUrl = 'ws://pc:8787'

  preferences.activateCli(id)

  preferences.modelId = 'gpt-test'

  preferences.setThreadModelSettings('same-thread', {
    modelId: 'gpt-test',
    effort: '',
    fast: false,
  })

  preferences.activateCli('codex')

  assert.notEqual(preferences.modelId, 'gpt-test')

  preferences.activateCli(id)

  assert.equal(preferences.modelId, 'gpt-test')
  const saved = normalizePreferences({
    ...preferences.$state,
    apiKey: 'fixture-secret',
  })

  assert.equal(saved.cliProvider, id)

  assert.equal(saved.cliProfiles?.[id].modelId, 'gpt-test')

  assert.equal(JSON.stringify(saved).includes('fixture-secret'), false)
})

for (const platform of ['h5', 'app'] as const) {
  for (const [type, label] of [['deepseek', 'Deep Code CLI']] as const) {
    test(
      platform +
        ' ' +
        label +
        ' 接入明确选择模型类型，保存并使用、当前项删除、遮罩保留草稿和主动关闭清理密钥',
      async (context) => {
        for (const [key, value] of Object.entries({
          requestAnimationFrame: (callback: FrameRequestCallback) =>
            setTimeout(() => callback(0), 16),
          cancelAnimationFrame: (id: number) => clearTimeout(id),
        })) {
          const original = Object.getOwnPropertyDescriptor(globalThis, key)

          Object.defineProperty(globalThis, key, { configurable: true, value })

          context.after(() => {
            if (original) {
              Object.defineProperty(globalThis, key, original)
            } else {
              Reflect.deleteProperty(globalThis, key)
            }
          })
        }
        const globals = {
          URL,
          document: {
            addEventListener: () => {},
            removeEventListener: () => {},
          },
        }
        const shell = compileComponent(
          new URL('../src/components/AppFormDialog.vue', import.meta.url),
          {
            './AppIcon.vue': { render: () => null },
          },
          globals,
          platform,
        )
        const submitted: Record<string, unknown>[] = []
        const used: string[] = []
        const visible = ref(true)
        const saving = ref(false)
        const activeProvider = ref<string>('codex')
        const removed: string[] = []
        let confirmDelete = false
        let finish!: () => void
        const state = {
          visible,
          saving,
          loading: ref(false),
          error: ref(''),
          connections: ref<ApiConnection[]>([]),
          clearError: () => {},
          close: () => {
            visible.value = false
          },
          save: async (value: Record<string, unknown>) => {
            submitted.push(value)

            saving.value = true

            await new Promise<void>((resolve) => {
              finish = resolve
            })

            saving.value = false

            return { revision: 1, connections: [entry], id }
          },
          remove: async (id: string) => {
            removed.push(id)

            state.connections.value = []

            return { revision: 2, connections: [] }
          },
        }
        const catalog: CliUpdateStatus[] = apiCliTypes.map((provider) => ({
          provider,
          installed: provider === 'codex' || provider === 'claude',
          current: provider === 'codex' ? '1.2.3' : '',
          latest: '1.2.3',
          installable: provider === type,
          available: false,
          updating: false,
          restartRequired: false,
          error: '',
        }))
        const deepCode = catalog.find((item) => item.provider === type)!
        const requests: string[] = []
        let notifyCatalog: (() => void) | undefined
        const component = compileComponent(
          new URL(
            '../src/pages/workspace/components/settings/ApiConnectionsDialog.vue',
            import.meta.url,
          ),
          {
            '@/components/AppFormDialog.vue': shell,
            '@/components/AppIcon.vue': { render: () => null },
            '@/services/message': {
              message: { success: () => {}, error: () => {} },
            },
            '@/services/dialog': {
              showDialog: async () => ({ confirm: confirmDelete }),
            },
            '@/services/transport': {
              transport: {
                subscribe: (handler: (event: { action: string }) => void) => {
                  notifyCatalog = () =>
                    handler({ action: 'cli.catalogChanged' })

                  return () => {
                    notifyCatalog = undefined
                  }
                },
                request: async (
                  action: string,
                  payload?: { provider: string },
                ) => {
                  requests.push(action)

                  if (action === 'cli.update') {
                    assert.equal(payload?.provider, type)

                    deepCode.updating = true
                  }

                  return catalog.map((item) => ({ ...item }))
                },
              },
            },
          },
          globals,
          platform,
        )
        const root = node('root')
        const stacked = ref(false)
        const app = renderer().createApp({
          render: () =>
            h(component, {
              state,
              activeProvider: activeProvider.value,
              connected: true,
              stacked: stacked.value,
              onUse: (value: string) => used.push(value),
            }),
        })

        app.mount(root)

        try {
          await flush()
          const input = (label: string) =>
            find(
              root,
              (element) =>
                element.type === 'input' &&
                element.props['aria-label'] === label,
            )!

          assert.ok(input('接入名称'))

          assert.ok(input('API Key'))

          assert.equal(
            input('API Key').props[platform === 'h5' ? 'type' : 'password'],
            platform === 'h5' ? 'password' : true,
          )

          assert.ok(input('服务地址'), '更多设置默认展开')

          assert.equal(input('服务地址').props.value, '')

          assert.match(
            String(input('服务地址').props.placeholder),
            new RegExp('https://api\\.example\\.com/v1'),
          )

          assert.ok(input('模型名称'))

          assert.ok(input('额度查询接口'))

          const modelType = find(
            root,
            (element) =>
              element.type === 'button' &&
              element.props['aria-label'] === label + ' 模型',
          )!

          assert.equal(modelType.props.disabled, true)

          for (const name of [
            'Codex CLI',
            'Grok',
            'Claude CLI',
            'Gemini CLI',
          ]) {
            assert.equal(
              find(
                root,
                (element) => element.props['aria-label'] === name + ' 模型',
              )!.props.disabled,
              name === 'Grok' || name === 'Gemini CLI',
            )
          }

          const download = () =>
            find(
              root,
              (element) => element.props['aria-label'] === '下载 ' + label,
            )

          assert.equal(download()?.props.disabled, false)

          ;(download()!.props.onClick as () => void)()

          await flush()

          assert.deepEqual(requests, ['cli.checkUpdates', 'cli.update'])

          assert.equal(download()?.props.disabled, true)

          assert.equal(modelType.props.disabled, true)

          Object.assign(deepCode, {
            installed: true,
            installable: false,
            updating: false,
            current: '1.2.3',
          })

          notifyCatalog?.()

          await flush()

          assert.equal(requests.at(-1), 'cli.updateStatus')

          assert.equal(download() === undefined, true, '下载完成后隐藏下载按钮')

          assert.equal(modelType.props.disabled, false)

          assert.equal(
            find(root, (element) => element.props.class === 'primary-button')!
              .props.disabled,
            true,
          )

          let stopped = false
          const surface = find(
            root,
            (element) => element.props.role === 'dialog',
          )!
          const clickSurface = surface.props.onClick as (event: unknown) => void

          clickSurface({
            stopPropagation: () => {
              stopped = true
            },
          })

          assert.equal(stopped, true)

          assert.equal(visible.value, true)
          const more = find(
            root,
            (element) =>
              element.type === 'button' &&
              element.props['aria-expanded'] === true,
          )!
          const clickMore = more.props.onClick as () => void

          clickMore()

          await nextTick()

          assert.equal(
            input('服务地址') === undefined,
            true,
            '折叠后隐藏服务地址',
          )

          assert.equal(
            input('额度查询接口') === undefined,
            true,
            '折叠后隐藏额度查询接口',
          )

          assert.equal(visible.value, true)

          clickMore()

          await nextTick()

          /** 模拟对应平台输入框的实际输入事件。
           * @param label 表单字段名称。
           * @param value 输入框的新值。
           */
          async function enter(label: string, value: string) {
            const onInput = input(label).props.onInput as (
              event: unknown,
            ) => void

            onInput({ detail: { value } })

            await nextTick()
          }

          for (const [base, expected] of [
            ['https://api.example.com/v1', 'https://api.example.com/v1/usage'],
            [' https://example.com ', 'https://example.com/v1/usage'],
            ['https://example.com///', 'https://example.com/v1/usage'],
            ['https://example.com/v1/', 'https://example.com/v1/usage'],
            [
              'https://example.com/proxy/v1beta',
              'https://example.com/proxy/v1/usage',
            ],
            [
              'http://localhost:8080/proxy/',
              'http://localhost:8080/proxy/v1/usage',
            ],
            ['https://', ''],
            ['', ''],
          ]) {
            await enter('服务地址', base)

            assert.equal(input('额度查询接口').props.value, expected)
          }

          await enter('服务地址', 'https://example.com')

          await enter('额度查询接口', 'https://example.com/custom/usage')

          await enter('服务地址', 'https://other.example.com')

          assert.equal(
            input('额度查询接口').props.value,
            'https://example.com/custom/usage',
            '手动修改后保留自定义地址，由服务端沿用同源校验',
          )

          await enter('额度查询接口', '')

          await enter('服务地址', 'https://third.example.com')

          assert.equal(
            input('额度查询接口').props.value,
            '',
            '主动清空使用旧默认接口',
          )

          await enter('额度查询接口', 'https://third.example.com/v1/usage')

          await enter('服务地址', 'https://example.com')

          assert.equal(
            input('额度查询接口').props.value,
            'https://example.com/v1/usage',
            '恢复为自动拼接值后继续联动',
          )

          for (const [field, value] of [
            ['服务地址', ' https://example.com '],
            ['模型名称', type + '-test'],
          ]) {
            const enter = input(field).props.onInput as (event: unknown) => void

            enter({ detail: { value } })
          }

          clickMore()

          await nextTick()

          for (const [label, value] of [
            ['接入名称', 'Opus'],
            ['API Key', 'fixture-secret'],
          ]) {
            const onInput = input(label).props.onInput as (
              event: unknown,
            ) => void

            onInput({
              detail: { value },
            })
          }

          await nextTick()

          if (platform === 'app') {
            for (const singleScreen of [true, false]) {
              stacked.value = singleScreen

              await nextTick()

              const columns = find(root, (element) =>
                String(element.props.class)
                  .split(' ')
                  .includes('api-connections'),
              )!

              assert.equal(
                String(columns.props.class).includes('api-stacked'),
                singleScreen,
              )

              assert.equal(input('接入名称').props.value, 'Opus')

              assert.equal(input('API Key').props.value, 'fixture-secret')
            }
          }

          const submit = find(
            root,
            (element) => element.props.class === 'primary-button',
          )!

          assert.equal(
            submit.props.disabled,
            true,
            '即使已填写名称和 Key，未选择类型仍不能保存',
          )

          ;(modelType.props.onClick as () => void)()

          await nextTick()

          assert.equal(
            find(root, (element) => element.props.class === 'primary-button')!
              .props.disabled,
            false,
          )

          assert.equal(
            find(
              root,
              (element) => element.props['aria-label'] === label + ' 模型',
            )!.props['aria-pressed'],
            true,
          )

          ;(
            find(root, (element) => element.props.class === 'primary-button')!
              .props.onClick as () => void
          )()

          await nextTick()

          assert.deepEqual(JSON.parse(JSON.stringify(submitted)), [
            {
              name: 'Opus',
              apiKey: 'fixture-secret',
              type,
              baseUrl: 'https://example.com',
              model: type + '-test',
              usageUrl: 'https://example.com/v1/usage',
            },
          ])
          const backdrop = find(
            root,
            (element) => element.props.class === 'app-form-dialog-dismiss',
          )!

          assert.ok(backdrop)

          ;(backdrop.props.onClick as (event: unknown) => void)({
            stopPropagation: () => {},
          })

          assert.equal(visible.value, true)

          finish()

          await flush()

          assert.deepEqual(used, [id])

          assert.equal(visible.value, false)

          state.connections.value = [entry]

          activeProvider.value = entry.id

          visible.value = true

          await nextTick()

          assert.ok(input('额度查询接口'), '重新打开后更多设置仍默认展开')

          assert.equal(input('额度查询接口').props.value, '')

          const editButton = find(
            root,
            (element) => element.props['aria-label'] === '编辑Opus',
          )!

          assert.equal(
            editButton.props.disabled,
            false,
            '当前选中接入可以直接编辑，无需先切换入口',
          )

          assert.equal(editButton.props['data-tooltip'], '编辑接入')

          for (const [savedUsage, expected] of [
            ['', 'https://changed.example.com/v1/usage'],
            [
              'https://example.com/v1/usage',
              'https://changed.example.com/v1/usage',
            ],
            ['/v1/usage', '/v1/usage'],
            ['https://example.com/custom', 'https://example.com/custom'],
          ]) {
            state.connections.value = [{ ...entry, usageUrl: savedUsage }]

            await nextTick()

            ;(editButton.props.onClick as () => void)()

            await nextTick()

            assert.equal(input('额度查询接口').props.value, savedUsage)

            await enter('服务地址', 'https://changed.example.com/v1/')

            assert.equal(input('额度查询接口').props.value, expected)
          }

          state.connections.value = [entry]

          await nextTick()

          await (editButton.props.onClick as () => void)()

          await nextTick()

          assert.equal(
            input('额度查询接口').props.value,
            '/v1/usage',
            '编辑时恢复已保存的查询接口',
          )

          assert.equal(input('API Key').props.value, '', '编辑时不回填密钥')

          await enter('服务地址', 'https://example.com/proxy')

          assert.equal(
            input('额度查询接口').props.value,
            '/v1/usage',
            '保留旧的自定义路径',
          )

          const clearUsage = input('额度查询接口').props.onInput as (
            event: unknown,
          ) => void

          clearUsage({ detail: { value: '' } })

          ;(
            find(root, (element) => element.props.class === 'primary-button')!
              .props.onClick as () => void
          )()

          await nextTick()

          assert.equal(
            submitted.at(-1)?.usageUrl,
            '',
            '清空接口应提交空值以恢复默认',
          )

          assert.equal(submitted.at(-1)?.apiKey, '', '修改接口时允许保留原 Key')

          assert.equal(submitted.at(-1)?.id, entry.id)

          assert.equal(
            editButton.props.disabled,
            true,
            '保存期间仍禁止重复编辑',
          )

          finish()

          await flush()

          assert.deepEqual(used, [id, id], '编辑当前接入后继续使用同一入口')

          visible.value = true

          activeProvider.value = entry.id

          await nextTick()

          const deleteButton = find(
            root,
            (element) => element.props['aria-label'] === '删除Opus',
          )!

          assert.equal(
            deleteButton.props.disabled,
            false,
            '当前选中接入也应允许删除',
          )

          await (deleteButton.props.onClick as () => Promise<void>)()

          assert.deepEqual(removed, [], '取消确认时保留接入')

          confirmDelete = true

          await (deleteButton.props.onClick as () => Promise<void>)()

          assert.deepEqual(removed, [entry.id])

          assert.deepEqual(state.connections.value, [])

          visible.value = true

          await nextTick()

          assert.equal(input('API Key').props.value, '')

          const enterDraft = input('API Key').props.onInput as (
            event: unknown,
          ) => void

          enterDraft({ detail: { value: 'unsaved-fixture-secret' } })

          await nextTick()

          ;(
            find(
              root,
              (element) => element.props.class === 'app-form-dialog-dismiss',
            )!.props.onClick as (event: unknown) => void
          )({ stopPropagation: () => {} })

          assert.equal(visible.value, true)

          assert.equal(input('API Key').props.value, 'unsaved-fixture-secret')

          const closeButton = find(
            root,
            (element) =>
              element.type === 'button' &&
              String(element.props.class)
                .split(' ')
                .includes('api-close-button'),
          )!

          ;(closeButton.props.onClick as () => void)()

          assert.equal(visible.value, false)

          await nextTick()

          visible.value = true

          await nextTick()

          assert.equal(input('API Key').props.value, '')

          await enter('服务地址', 'https://new.example.com')

          assert.equal(
            input('额度查询接口').props.value,
            'https://new.example.com/v1/usage',
            '重新打开表单后重置手动修改状态',
          )

          const dismissButton = find(
            root,
            (element) => element.props['aria-label'] === '关闭API接入管理',
          )!

          ;(dismissButton.props.onClick as () => void)()

          assert.equal(visible.value, false)
        } finally {
          app.unmount()
        }
      },
    )
  }
}
