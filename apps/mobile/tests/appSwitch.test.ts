import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, reactive } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

for (const platform of ['h5', 'app'] as const) {
  test(
    platform +
      ' 共用开关显示实际状态，点击和键盘提交一次切换意图，禁用后不触发',
    async () => {
      const component = compileComponent(
        new URL('../src/components/AppSwitch.vue', import.meta.url),
        {},
        {},
        platform,
      )
      const state = reactive({ modelValue: false, disabled: false })
      const updates: boolean[] = []
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            ...state,
            label: '测试开关',
            'onUpdate:modelValue': (value: boolean) => updates.push(value),
          }),
      })

      app.mount(root)

      try {
        const button = find(root, 'button')!

        assert.equal(button.props.role, 'switch')

        assert.equal(button.props['aria-label'], '测试开关')

        assert.equal(button.props['aria-checked'], false)

        assert.equal(button.props.tabindex, 0)

        ;(button.props.onClick as () => void)()

        await nextTick()

        assert.deepEqual(updates, [true])

        assert.equal(button.props['aria-checked'], false)

        state.modelValue = true

        await nextTick()

        assert.equal(button.props['aria-checked'], true)

        assert.match(
          String(button.props.class),
          new RegExp('app-switch--enabled'),
        )

        const handlers = button.props.onKeydown as ((event: unknown) => void)[]

        for (const key of ['Enter', ' ']) {
          for (const handler of handlers) {
            handler({ key, preventDefault: () => {} })
          }
        }

        assert.deepEqual(updates, [true, false, false])

        state.disabled = true

        await nextTick()

        assert.equal(button.props.disabled, true)

        assert.equal(button.props['aria-disabled'], true)

        assert.equal(button.props.tabindex, -1)

        assert.equal(button.props['aria-checked'], true)

        ;(button.props.onClick as () => void)()

        for (const handler of handlers) {
          handler({ key: 'Enter', preventDefault: () => {} })
        }

        assert.deepEqual(updates, [true, false, false])
      } finally {
        app.unmount()
      }
    },
  )

  for (const name of ['deepseek', 'grok']) {
    test(
      platform + ' ' + name + ' 图标使用主题单色，网页与原生使用对应图形资源',
      () => {
        const component = compileComponent(
          new URL('../src/components/AppIcon.vue', import.meta.url),
          {},
          {},
          platform,
        )
        const root = node('root')
        const app = renderer().createApp({
          render: () => h(component, { name }),
        })

        app.mount(root)

        try {
          const icon = find(root, 'image')!

          assert.equal(
            icon.props.src,
            '/static/icons/' + name + '.' + (platform === 'h5' ? 'svg' : 'png'),
          )

          assert.match(
            String(icon.props.class),
            new RegExp('app-icon--monochrome'),
          )

          assert.equal(
            String(icon.props.class).includes('app-icon--brand'),
            false,
          )
        } finally {
          app.unmount()
        }
      },
    )
  }
}
