import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

for (const platform of ['h5', 'app'] as const) {
  test(`${platform} 日期时间面板支持选择、取消、闰年和禁用`, async () => {
    const component = compileComponent(
      new URL('../src/components/AppDateTimePicker.vue', import.meta.url),
      {},
      { document: { body: undefined } },
      platform,
    )
    const value = ref('2030-01-02T15:09')
    const mode = ref<'date' | 'time' | 'datetime'>('datetime')
    const disabled = ref(false)
    const root = node('root')
    const changes: string[] = []
    const app = renderer((type) =>
      Object.assign(node(type), {
        closest: () => undefined,
        querySelector: () => undefined,
        focus: () => {},
      }),
    ).createApp({
      render: () =>
        h(component, {
          modelValue: value.value,
          mode: mode.value,
          label: '发送时间',
          disabled: disabled.value,
          'onUpdate:modelValue': (next: string) => {
            changes.push(next)

            value.value = next
          },
        }),
    })

    const control = (label: string) =>
      find(root, (el) => el.props['aria-label'] === label)

    /** 在真实组件上触发按钮点击。
     * @param button 当前可用的按钮节点。
     */
    async function click(button: ReturnType<typeof control>) {
      assert.ok(button)
      const handler = button.props.onClick as () => void

      handler()

      await nextTick()
    }

    /** 在时间面板中输入小时或分钟。
     * @param label 时间字段名称。
     * @param input 用户输入的数字。
     */
    async function type(label: string, input: string) {
      const field = control(label)

      assert.ok(field)
      const handler = field.props.onInput as (event: unknown) => void

      handler({ detail: { value: input } })

      await nextTick()
    }

    app.mount(root)

    try {
      await click(control('发送时间：日期'))

      assert.equal(control('2030-01-02')?.props['aria-pressed'], true)

      await click(control('下个月'))

      await click(control('2030-02-03'))

      assert.equal(value.value, '2030-02-03T15:09')

      await click(control('发送时间：时间'))

      await type('小时', '24')

      assert.equal(control('确定')?.props.disabled, true)

      await click(control('确定'))

      assert.equal(changes.length, 1)

      await type('小时', '18')

      await type('分钟', '5')

      await click(control('确定'))

      assert.equal(value.value, '2030-02-03T18:05')

      await click(control('发送时间：日期'))

      await click(control('关闭选择器'))

      assert.equal(changes.length, 2)

      disabled.value = true

      await nextTick()

      await click(control('发送时间：时间'))

      assert.equal(control('选择时间'), undefined)

      disabled.value = false

      value.value = '2024-02-28'

      mode.value = 'date'

      await nextTick()

      await click(control('发送时间'))

      await click(control('2024-02-29'))

      assert.equal(value.value, '2024-02-29')

      await click(control('发送时间'))

      await click(control('清空'))

      assert.equal(value.value, '')

      mode.value = 'time'

      value.value = '07:05'

      await nextTick()

      await click(control('发送时间'))

      assert.equal(control('小时')?.props.value, '07')

      await click(control('清空'))

      assert.equal(value.value, '')
    } finally {
      app.unmount()
    }
  })
}
