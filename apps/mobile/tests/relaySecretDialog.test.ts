import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, type SetupContext } from 'vue'
import { useRelaySecret } from '../src/composables/useRelaySecret'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

for (const platform of ['h5', 'app'] as const) {
  test(
    platform +
      ' 密钥弹窗遮罩和拖选不关闭，失败可重填，保存中禁止重复提交及关闭',
    async (context) => {
      const state = useRelaySecret()
      let attempts = 0
      let finish!: () => void
      const pending = state.open(async () => {
        attempts++

        if (attempts === 1) {
          throw new Error('中转注册密钥错误')
        }

        await new Promise<void>((resolve) => {
          finish = resolve
        })
      }, '请填写 RELAY_SECRET')
      const globals = {
        document: { addEventListener: () => {}, removeEventListener: () => {} },
      }
      const base = compileComponent(
        new URL('../src/components/AppFormDialog.vue', import.meta.url),
        {
          './MotionPresence.vue': (
            props: { visible: boolean },
            { slots }: SetupContext,
          ) => (props.visible ? h('view', slots.default?.()) : null),
          './AppIcon.vue': { render: () => null },
        },
        globals,
        platform,
      )
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/connection/RelaySecretDialog.vue',
          import.meta.url,
        ),
        {
          '@/components/AppFormDialog.vue': base,
        },
        globals,
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () => h(component, { state }),
      })

      app.mount(root)

      context.after(() => {
        state.cancel()

        app.unmount()
      })

      const backdrop = find(
        root,
        (item) => item.props.class === 'app-form-dialog-dismiss',
      )!

      ;(backdrop.props.onClick as (event: unknown) => void)({
        stopPropagation: () => {},
      })

      assert.equal(state.visible.value, true)

      const surface = find(root, (item) => item.props.role === 'dialog')!

      ;(surface.props.onClick as (event: unknown) => void)({
        stopPropagation: () => {},
      })

      ;(backdrop.props.onClick as (event: unknown) => void)({
        stopPropagation: () => {},
      })

      assert.equal(state.visible.value, true, '拖选从内容结束于遮罩不能关闭')

      const input = find(
        root,
        (item) => item.props['aria-label'] === 'RELAY_SECRET',
      )!

      assert.equal(
        platform === 'h5' ? input.props.type : input.props.password,
        platform === 'h5' ? 'password' : true,
      )

      ;(input.props.onInput as (event: unknown) => void)({
        detail: { value: 'short' },
      })

      await state.save()

      assert.equal(attempts, 0)

      ;(input.props.onInput as (event: unknown) => void)({
        detail: { value: 'wrong'.repeat(8) },
      })

      await state.save()

      await nextTick()

      assert.equal(state.visible.value, true)

      assert.match(
        find(root, (item) => item.props.role === 'alert')!.text,
        new RegExp('密钥错误'),
      )

      ;(input.props.onInput as (event: unknown) => void)({
        detail: { value: 'correct'.repeat(6) },
      })

      const saving = state.save()

      await nextTick()

      const close = find(
        root,
        (item) => item.props['aria-label'] === '关闭中转密钥',
      )!

      assert.equal(close.props.disabled, true)

      ;(close.props.onClick as () => void)()

      await state.save()

      assert.equal(attempts, 2)

      assert.equal(state.visible.value, true)

      finish()

      await saving

      assert.equal(await pending, true)

      assert.equal(state.visible.value, false)

      assert.equal(state.secret.value, '')
    },
  )
}

test('切换电脑或卸载取消旧输入，迟到保存响应不关闭新弹窗', async () => {
  const state = useRelaySecret()
  let finish!: () => void
  const old = state.open(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
    '',
  )

  state.secret.value = 'secret'.repeat(8)

  const saving = state.save()
  const current = state.open(async () => {}, '新电脑')

  assert.equal(await old, false)

  finish()

  await saving

  assert.equal(state.visible.value, true)

  assert.equal(state.secret.value, '')

  assert.equal(state.error.value, '新电脑')

  state.cancel()

  assert.equal(await current, false)
})
