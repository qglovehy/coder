import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref } from 'vue'
import type { CliProvider } from '../src/services/cliProfiles'
import type { RemoteConversation } from '../src/types/protocol'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

for (const platform of ['h5', 'app'] as const) {
  test(
    platform + ' 空会话提示随服务切换，DeepSeek 不再显示 Codex',
    async () => {
      const provider = ref<CliProvider | undefined>()
      const thread = ref<RemoteConversation | null>(null)
      const stub = { render: () => null }
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/chat/ChatStream.vue',
          import.meta.url,
        ),
        {
          './UserInputCard.vue': stub,
          './MessageContent.vue': stub,
          './MessageCopyButton.vue': stub,
          './MessageNavigator.vue': stub,
          './ChatScroll.vue': stub,
          './ActivityGroup.vue': stub,
          './TurnDuration.vue': stub,
          './FileChangesSummary.vue': stub,
          '@/components/AppIcon.vue': stub,
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            provider: provider.value,
            thread: thread.value,
            busy: false,
            opening: false,
            diff: '',
            revision: 0,
          }),
      })

      app.mount(root)

      try {
        const subtitle = find(
          root,
          (element) => element.props.class === 'empty-subtitle',
        )!

        assert.equal(subtitle.text, '选择项目，让电脑上的 Codex 帮你完成任务。')

        for (const emptyThread of [
          null,
          {
            id: 'empty',
            projectId: 'project',
            name: '新聊天',
            updatedAt: 1,
            turns: [],
          },
        ]) {
          thread.value = emptyThread

          for (const [value, label] of [
            ['deepseek', 'Deep Code'],
            ['codex2', 'Codex'],
            ['grok', 'Grok'],
            ['deepseek', 'Deep Code'],
            ['codex', 'Codex'],
          ] as const) {
            provider.value = value

            await nextTick()

            assert.equal(
              subtitle.text,
              '选择项目，让电脑上的 ' + label + ' 帮你完成任务。',
            )
          }
        }
      } finally {
        app.unmount()
      }
    },
  )
}
