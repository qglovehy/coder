import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

test('分段选择更新同一个滑块的位置，重复点击不提交，禁用时不改变选项', async () => {
  const selected = ref('light')
  const disabled = ref(false)
  const changes: string[] = []
  const component = compileComponent(
    new URL('../src/components/AppSegmentedControl.vue', import.meta.url),
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        modelValue: selected.value,
        disabled: disabled.value,
        label: '外观主题',
        options: [
          { value: 'light', label: '明亮' },
          { value: 'dark', label: '深色' },
          { value: 'system', label: '跟随系统' },
        ],
        'onUpdate:modelValue': (value: string) => {
          selected.value = value

          changes.push(value)
        },
      }),
  })

  app.mount(root)

  try {
    const indicator = find(
      root,
      (element) => String(element.props.class).split(' ').includes('segment-indicator'),
    )!

    assert.equal(
      (indicator.props.style as Record<string, string>).transform,
      'translateX(0%)',
    )
    const system = find(
      root,
      (element) => element.type === 'button' && element.props['aria-label'] === '跟随系统',
    )!

    ;(system.props.onClick as () => void)()

    await nextTick()

    assert.equal(
      find(root, (element) => String(element.props.class).split(' ').includes('segment-indicator')),
      indicator,
    )

    assert.equal(
      (indicator.props.style as Record<string, string>).transform,
      'translateX(200%)',
    )

    assert.equal(system.props['aria-pressed'], true)

    ;(system.props.onClick as () => void)()

    assert.deepEqual(changes, ['system'])
    const dark = find(
      root,
      (element) => element.type === 'button' && element.props['aria-label'] === '深色',
    )!

    ;(dark.props.onClick as () => void)()

    await nextTick()

    assert.equal(
      (indicator.props.style as Record<string, string>).transform,
      'translateX(100%)',
    )

    disabled.value = true

    await nextTick()

    ;(system.props.onClick as () => void)()

    assert.equal(selected.value, 'dark')

    assert.equal(system.props.disabled, true)
  } finally {
    app.unmount()
  }
})
