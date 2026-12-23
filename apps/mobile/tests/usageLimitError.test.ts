import assert from 'node:assert/strict'
import test from 'node:test'
import { computed, effectScope, h, nextTick, reactive, ref } from 'vue'
import {
  isUsageLimitError,
  localizeUsageLimitError,
} from '../src/services/usageLimitError'
import { useMessageError } from '../src/composables/useMessageError'
import { message, messageNotice } from '../src/services/message'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'
import type { RemoteConversation } from '../src/types/protocol'

const limit =
  "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 11:41 AM."

test('只本地化明确的额度错误，保留重试时间与链接，不改普通限流和其他错误', () => {
  const localized = localizeUsageLimitError(limit)

  assert.match(localized, new RegExp('使用额度上限'))

  assert.match(localized, new RegExp('11:41 AM'))

  assert.match(
    localized,
    new RegExp('https:\\/\\/chatgpt.com\\/codex\\/settings\\/usage'),
  )

  assert.equal(localizeUsageLimitError(localized), localized)

  for (const error of [
    'Too many requests',
    'Permission denied',
    'Network timeout',
  ]) {
    assert.equal(isUsageLimitError(error), false)

    assert.equal(localizeUsageLimitError(error), error)
  }
})

test('额度错误不弹 toast，其他错误依然反馈，已有提示切换为额度错误时收起', async () => {
  const scope = effectScope()
  const error = ref('')

  message.close()

  scope.run(() =>
    useMessageError(
      computed(() => (isUsageLimitError(error.value) ? '' : error.value)),
      '操作失败',
    ),
  )

  try {
    error.value = limit

    await nextTick()

    assert.equal(messageNotice.value, null)

    error.value = limit

    await nextTick()

    assert.equal(messageNotice.value, null)

    error.value = '连接已断开'

    await nextTick()

    assert.equal(messageNotice.value?.text, '操作失败')

    error.value = limit

    await nextTick()

    assert.equal(messageNotice.value, null)
  } finally {
    scope.stop()

    message.close()
  }
})

test('首次请求即超额也在会话内显示，完成事件带相同错误后不重复显示', async () => {
  const stub = { render: () => null }
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/chat/ChatStream.vue',
      import.meta.url,
    ),
    {
      './ChatScroll.vue': {
        props: ['rows'],
        /** 展示真实消息组件传入的全部行，测试不替换错误正文。
         * @param this 测试滚动容器的行和插槽。
         */
        render(this: {
          rows: { key: string }[]
          $slots: { default: (value: unknown) => unknown }
        }) {
          return h(
            'view',
            this.rows.map((row) => this.$slots.default({ row })),
          )
        },
      },
      './MessageContent.vue': stub,
      './MessageNavigator.vue': stub,
      './ActivityGroup.vue': stub,
      './TurnDuration.vue': stub,
      './FileChangesSummary.vue': stub,
      './UserInputCard.vue': stub,
      '@/components/AppIcon.vue': stub,
    },
  )
  const thread = reactive<RemoteConversation>({
    id: 't',
    projectId: 'p',
    name: '额度测试',
    turns: [],
  })
  const root = node('root')
  const runtimeError = ref(limit)
  const app = renderer().createApp({
    render: () =>
      h(component, {
        thread,
        busy: false,
        opening: false,
        diff: '',
        revision: thread.turns.length,
        runtimeError: runtimeError.value,
      }),
  })

  app.mount(root)

  try {
    assert.match(
      find(root, (element) => element.props.role === 'alert')?.text || '',
      new RegExp('使用额度上限'),
    )

    runtimeError.value = limit

    await nextTick()

    assert.match(
      find(root, (element) => element.props.role === 'alert')?.text || '',
      new RegExp('当前账户的使用额度上限'),
    )

    thread.turns.push({
      id: 'turn',
      status: 'failed',
      items: [],
      error: limit,
    })

    await nextTick()

    assert.equal(
      find(root, (element) => element.props.role === 'alert'),
      undefined,
    )

    assert.match(
      find(root, (element) =>
        String(element.props.class).includes('quota-error'),
      )?.text || '',
      new RegExp('11:41 AM 后重试'),
    )
  } finally {
    app.unmount()
  }
})
