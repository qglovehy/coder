import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref } from 'vue'
import { setTimeout as delay } from 'node:timers/promises'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'

/** 收集面板实际显示的文字。
 * @param root 当前组件节点。
 */
function text(root: HostNode): string {
  return root.text + root.children.map(text).join('')
}

test('App 定时任务打开后提示不可用原因，恢复支持后读取任务，忽略失效连接的结果', async (context) => {
  const originalFrame = Object.getOwnPropertyDescriptor(
    globalThis,
    'requestAnimationFrame',
  )
  const originalCancel = Object.getOwnPropertyDescriptor(
    globalThis,
    'cancelAnimationFrame',
  )

  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: (callback: () => void) => setTimeout(callback, 0),
  })

  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    value: clearTimeout,
  })

  context.after(() => {
    for (const [key, descriptor] of [
      ['requestAnimationFrame', originalFrame],
      ['cancelAnimationFrame', originalCancel],
    ] as const) {
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, key)
      }
    }
  })
  const calls: string[] = []
  const available = ref(false)
  const connected = ref(true)
  const open = ref(false)
  let finish: (value: unknown) => void = () => {}
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/TaskSchedules.vue',
      import.meta.url,
    ),
    {
      '@/composables/useAttachments': {
        useAttachments: () => ({ files: ref([]), clear: () => {} }),
      },
      './assistant/useAssistant': { identifier: () => 'draft' },
    },
    { setInterval, clearInterval },
    'app',
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        open: open.value,
        available: available.value,
        connected: connected.value,
        agentKey: 'computer',
        effect: 'default',
        request: (action: string) => {
          calls.push(action)

          return new Promise((resolve) => {
            finish = resolve
          })
        },
        onClose: () => {
          open.value = false
        },
      }),
  })

  app.mount(root)

  try {
    open.value = true

    await delay(30)

    assert.ok(text(root).includes('电脑端暂不支持定时任务'))

    assert.ok(!text(root).includes('正在读取任务'))

    assert.deepEqual(calls, [])

    available.value = true

    await nextTick()

    assert.deepEqual(calls, ['taskSchedules.list'])

    assert.ok(text(root).includes('正在读取任务'))

    available.value = false

    await nextTick()

    finish({ tasks: [] })

    await delay(0)

    assert.ok(!text(root).includes('暂无定时任务'))

    connected.value = false

    await nextTick()

    assert.ok(text(root).includes('电脑未连接'))
    const close = find(
      root,
      (item) => item.props['aria-label'] === '关闭定时任务',
    )!

    ;(close.props.onClick as () => void)()

    await nextTick()

    assert.equal(open.value, false)

    connected.value = true

    available.value = true

    open.value = true

    await nextTick()

    finish({ tasks: [] })

    await delay(0)

    assert.ok(text(root).includes('暂无定时任务'))
  } finally {
    app.unmount()
  }
})
