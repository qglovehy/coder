import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync } from 'node:fs'
import { h, nextTick, ref, type Slots } from 'vue'
import type { ApiConnection } from '@coder/protocol/apiConnections'
import type {
  RemoteConversation,
  RemoteExecution,
  RemoteTurn,
} from '../src/types/protocol'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

const api = 'api-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as const
const local = 'api-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' as const
const gemini = 'api-cccccccccccccccccccccccccccccccc' as const
const removed = 'api-dddddddddddddddddddddddddddddddd' as const

for (const platform of ['h5', 'app'] as const) {
  test(`${platform} 回复模型标识使用对应品牌资源，历史来源不随当前 CLI 改变`, async () => {
    const connections = ref<
      Pick<ApiConnection, 'id' | 'name' | 'kind' | 'type'>[]
    >([
      { id: gemini, name: 'Gemini 接入', type: 'gemini' },
      { id: api, name: 'A6API', type: 'codex' },
      { id: local, name: '本机模型', type: 'codex', kind: 'local' },
    ])
    const thread = ref<RemoteConversation>({
      id: 'thread',
      projectId: 'project',
      name: '模型回复',
      updatedAt: 0,
      turns: [
        {
          id: 'turn',
          status: 'completed',
          durationMs: 133000,
          execution: { provider: 'codex', model: 'gpt-6.1-sol' },
          items: [{ id: 'reply', type: 'agentMessage', text: '已完成' }],
        },
      ],
    })
    const stub = { render: () => null }
    const component = compileComponent(
      new URL(
        '../src/pages/workspace/components/chat/ChatStream.vue',
        import.meta.url,
      ),
      {
        './ChatScroll.vue': {
          props: ['rows'],
          setup:
            (
              props: { rows: { kind: string; turn?: RemoteTurn }[] },
              { slots }: { slots: Slots },
            ) =>
            () =>
              h(
                'view',
                props.rows
                  .filter((row) => row.kind === 'timing')
                  .flatMap((row) => slots.default?.({ row }) || []),
              ),
        },
        './MessageContent.vue': stub,
        './MessageCopyButton.vue': stub,
        './MessageNavigator.vue': stub,
        './ActivityGroup.vue': stub,
        './UserInputCard.vue': stub,
        './FileChangesSummary.vue': stub,
      },
      {},
      platform,
    )
    const root = node('root')
    const app = renderer().createApp({
      render: () =>
        h(component, {
          thread: thread.value,
          provider: 'deepseek',
          connections: connections.value,
          busy: false,
          opening: false,
          diff: '',
          revision: 0,
        }),
    })

    app.mount(root)

    try {
      const cases: [RemoteExecution, string, string][] = [
        [
          { provider: gemini, model: 'gemini-3.8-flash' },
          'gemini',
          'Gemini 接入',
        ],
        [{ provider: 'codex', model: 'gpt-6.1-sol' }, 'codex1', 'Codex'],
        [{ provider: 'codex2', model: 'gpt-6.1-sol' }, 'codex2', 'Codex'],
        [{ provider: 'codex3', model: 'gpt-6.1-sol' }, 'codex3', 'Codex'],
        [
          { provider: 'deepseek', model: 'deepseek-chat' },
          'deepseek',
          'Deep Code',
        ],
        [{ provider: api, model: 'DeepSeek-Chat' }, 'codex', 'A6API'],
        [{ provider: api, model: 'o3' }, 'codex', 'A6API'],
        [{ provider: api, model: 'gpt-6.1-sol' }, 'codex', 'A6API'],
        [{ provider: local, model: 'qwen:8b' }, 'local-model', '本机模型'],
        [
          { provider: api, model: 'custom-deployment-with-a-long-name' },
          'codex',
          'A6API',
        ],
        [{ provider: removed, model: 'DeepSeek-Chat' }, 'deepseek', 'API 接入'],
        [{ provider: removed, model: 'o3' }, 'codex', 'API 接入'],
        [
          { provider: removed, model: 'custom-deployment-with-a-long-name' },
          'terminal',
          'API 接入',
        ],
      ]

      for (const [execution, icon, label] of cases) {
        thread.value.turns[0].execution = execution

        await nextTick()
        const source =
          '/static/icons/' + icon + (platform === 'h5' ? '.svg' : '.png')
        const header = find(
          root,
          (element) => element.props.class === 'response-timing',
        )!
        const image = find(header, 'image')!

        assert.equal(image.props.src, source)

        assert.equal(
          existsSync(new URL('../src' + source, import.meta.url)),
          true,
        )

        assert.equal(image.props['aria-hidden'], 'true')

        assert.equal(
          find(header, (element) => element.props.class === 'execution-source')
            ?.text,
          label,
        )

        assert.equal(
          find(header, (element) => element.props.class === 'execution-label')!
            .text,
          execution.model,
        )

        assert.ok(
          find(header, (element) => element.text === '已处理 2分钟13秒'),
        )
      }

      thread.value.turns[0].execution = {
        provider: gemini,
        model: 'gemini-3.8-flash',
      }

      thread.value.turns[0].status = 'inProgress'

      await nextTick()

      const header = find(
        root,
        (element) => element.props.class === 'response-timing',
      )!
      const extension = platform === 'h5' ? '.svg' : '.png'

      assert.equal(
        find(header, 'image')?.props.src,
        '/static/icons/gemini' + extension,
      )

      const savedConnections = connections.value

      connections.value = []

      await nextTick()

      assert.equal(
        find(header, 'image')?.props.src,
        '/static/icons/terminal' + extension,
      )

      assert.equal(
        find(root, (element) => element.props.class === 'execution-source')
          ?.text,
        'API 接入',
      )

      connections.value = savedConnections

      thread.value.turns[0].status = 'completed'

      await nextTick()

      assert.equal(
        find(header, 'image')?.props.src,
        '/static/icons/gemini' + extension,
      )

      delete thread.value.turns[0].execution

      await nextTick()

      assert.equal(
        find(root, (element) => element.props.class === 'response-model'),
        undefined,
      )

      assert.ok(find(root, (element) => element.text === '已处理 2分钟13秒'))

      assert.equal(
        find(root, (element) => element.props.class === 'execution-source'),
        undefined,
      )
    } finally {
      app.unmount()
    }
  })
}
