import assert from 'node:assert/strict'
import test from 'node:test'
import { computed, h } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

for (const platform of ['h5', 'app'] as const) {
  test(
    platform + ' 弹层隔离滑动冒泡，页面禁滚不会取消内部列表的默认滚动',
    () => {
      const component = compileComponent(
        new URL('../src/components/MotionPresence.vue', import.meta.url),
        {
          '../composables/usePresence': {
            usePresence: (visible: () => boolean) => ({
              rendered: computed(visible),
              shown: computed(visible),
            }),
          },
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(
            component,
            { visible: true },
            {
              default: () => h('view', { class: 'scroll-content' }, '末尾模型'),
            },
          ),
      })

      app.mount(root)

      try {
        const panel = find(root, (element) =>
          String(element.props.class).includes('motion-presence'),
        )!
        let stopped = false
        let prevented = false
        const event = {
          stopPropagation: () => {
            stopped = true
          },
          preventDefault: () => {
            prevented = true
          },
        }

        ;(panel.props.onTouchmove as ((event: unknown) => void) | undefined)?.(
          event,
        )

        // 模拟 App disableScroll 在 document 层安装的 preventDefault 监听。
        if (!stopped) {
          event.preventDefault()
        }

        assert.equal(stopped, true)

        assert.equal(
          prevented,
          false,
          '内部滚动不应被页面或弹层 preventDefault 取消',
        )

        assert.ok(find(root, (element) => element.text === '末尾模型'))
      } finally {
        app.unmount()
      }
    },
  )
}
