import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { nextTick } from 'vue'
import * as dialog from '../src/services/dialog'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

/** 使用真实公共弹窗和过渡组件，补齐 Node 环境的浏览器帧调度。
 * @param context 当前测试的清理上下文。
 */
function compileDialog(context: TestContext) {
  for (const [name, value] of Object.entries({
    requestAnimationFrame: (callback: FrameRequestCallback) =>
      setTimeout(() => callback(0), 16),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)

    Object.defineProperty(globalThis, name, { configurable: true, value })

    context.after(() => {
      if (original) {
        Object.defineProperty(globalThis, name, original)
      } else {
        Reflect.deleteProperty(globalThis, name)
      }
    })
  }

  return compileComponent(
    new URL('../src/components/AppDialog.vue', import.meta.url),
    { '../services/dialog': dialog },
  )
}

test('公共弹窗依次展示，取消不确认，旧弹窗重复点击不能确认下一项', async (context) => {
  const component = compileDialog(context)
  const root = node('root')
  const app = renderer().createApp(component)

  app.mount(root)

  try {
    let consumed = false
    const reset = dialog
      .showDialog({
        title: '确认重置 Codex 额度',
        content: '有效至 2026/10/23 02:25。\n确定消耗 1 次重置资格吗？',
        confirmText: '确定消耗',
      })
      .then((result) => {
        consumed = result.confirm

        return result
      })
    const reminder = dialog.showDialog({
      title: '电脑电量不足',
      content: '请连接电源',
      showCancel: false,
      confirmText: '知道了',
    })

    await nextTick()

    assert.equal(consumed, false)

    assert.ok(find(root, (item) => item.text.includes('有效至 2026/10/23')))

    const cancel = find(
      root,
      (item) => String(item.props.class).split(' ').includes('app-dialog-cancel'),
    )!
    const staleConfirm = find(
      root,
      (item) => String(item.props.class).split(' ').includes('app-dialog-confirm'),
    )!.props.onClick as () => void

    ;(cancel.props.onClick as () => void)()

    assert.deepEqual(await reset, { confirm: false })

    await nextTick()

    staleConfirm()

    assert.equal(dialog.dialogNotice.value?.title, '电脑电量不足')

    assert.equal(
      find(root, (item) => String(item.props.class).split(' ').includes('app-dialog-cancel')),
      undefined,
    )

    const confirm = find(
      root,
      (item) => String(item.props.class).split(' ').includes('app-dialog-confirm'),
    )!

    assert.equal(confirm.text, '知道了')

    ;(confirm.props.onClick as () => void)()

    assert.deepEqual(await reminder, { confirm: true })

    await nextTick()

    assert.equal(dialog.dialogNotice.value, null)
  } finally {
    app.unmount()
  }
})

test('公共弹窗卸载时取消当前和排队请求，重新挂载没有残留', async (context) => {
  const component = compileDialog(context)
  const app = renderer().createApp(component)

  app.mount(node('root'))

  const current = dialog.showDialog({
    title: '重置确认',
    content: '确认消耗？',
  })
  const queued = dialog.showDialog({ title: '权限提示', content: '去设置？' })

  await nextTick()

  app.unmount()

  assert.deepEqual(await current, { confirm: false })

  assert.deepEqual(await queued, { confirm: false })

  assert.equal(dialog.dialogNotice.value, null)
})

test('公共弹窗使用统一进退场过渡，遮罩取消且正文点击不关闭', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const root = node('root')
  const app = renderer().createApp(compileDialog(context))

  app.mount(root)

  try {
    const result = dialog.showDialog({
      title: '移除项目',
      content: '确认移除？',
    })

    await nextTick()

    await nextTick()

    const backdrop = find(root, (item) =>
      String(item.props.class).includes('app-dialog-backdrop'),
    )!
    const surface = find(root, (item) => item.props.role === 'dialog')!

    assert.match(String(backdrop.props.class), new RegExp('motion-presence'))

    assert.doesNotMatch(String(backdrop.props.class), new RegExp('shown'))

    context.mock.timers.tick(16)

    await nextTick()

    assert.match(String(backdrop.props.class), new RegExp('shown'))

    let stopped = false

    ;(surface.props.onClick as (event: unknown) => void)({
      stopPropagation: () => {
        stopped = true
      },
    })

    assert.equal(stopped, true)

    assert.equal(dialog.dialogNotice.value?.title, '移除项目')

    ;(backdrop.props.onClick as () => void)()

    assert.deepEqual(await result, { confirm: false })

    await nextTick()

    assert.equal(backdrop.props['aria-hidden'], true)

    assert.equal(backdrop.props.inert, true)

    assert.doesNotMatch(String(backdrop.props.class), new RegExp('shown'))

    assert.equal(
      find(root, (item) => item.props.role === 'dialog'),
      surface,
    )

    context.mock.timers.tick(179)

    await nextTick()

    assert.ok(find(root, (item) => item.props.role === 'dialog'))

    context.mock.timers.tick(1)

    await nextTick()

    assert.equal(
      find(root, (item) => item.props.role === 'dialog'),
      undefined,
    )
  } finally {
    app.unmount()
  }
})

test('无取消按钮的温度弹窗可通过遮罩关闭，过期遮罩不会关闭后续弹窗', async (context) => {
  const root = node('root')
  const app = renderer().createApp(compileDialog(context))

  app.mount(root)

  try {
    const detail = dialog.showDialog({
      title: '电脑温度',
      content: '电脑温度：43.1°C',
      showCancel: false,
      confirmText: '知道了',
    })
    const queued = dialog.showDialog({
      title: '移除项目',
      content: '确认移除？',
    })

    await nextTick()

    assert.equal(
      find(root, (item) => String(item.props.class).split(' ').includes('app-dialog-cancel')),
      undefined,
    )

    const staleClick = find(root, (item) =>
      String(item.props.class).includes('app-dialog-backdrop'),
    )!.props.onClick as () => void

    staleClick()

    assert.deepEqual(await detail, { confirm: false })

    await nextTick()

    staleClick()

    assert.equal(dialog.dialogNotice.value?.title, '移除项目')

    const confirm = find(
      root,
      (item) => String(item.props.class).split(' ').includes('app-dialog-confirm'),
    )!

    ;(confirm.props.onClick as () => void)()

    assert.deepEqual(await queued, { confirm: true })
  } finally {
    app.unmount()
  }
})
