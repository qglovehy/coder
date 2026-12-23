import assert from 'node:assert/strict'
import test from 'node:test'
import { h, KeepAlive, nextTick, ref } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

const component = compileComponent(
  new URL('../src/components/AppScrollView.vue', import.meta.url),
)

test('滚动容器挂载时不开启滚动或目标定位，节点就绪后转发跨端属性和事件', async () => {
  const root = node('root')
  const events: unknown[] = []
  const app = renderer().createApp({
    render: () =>
      h(component, {
        scrollY: true,
        scrollIntoView: 'target',
        class: 'consumer-scroll',
        onScroll: (event: unknown) => events.push(event),
      }),
  })

  app.mount(root)
  const scroll = find(root, 'scroll-view')!

  assert.equal(scroll.props['scroll-y'], false)

  assert.equal(scroll.props['scroll-into-view'], '')

  await nextTick()

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(scroll.props['scroll-y'], true)

  assert.equal(scroll.props['scroll-into-view'], 'target')

  assert.equal(scroll.props.class, 'consumer-scroll')
  const event = {
    detail: { scrollTop: 120, scrollLeft: 30, scrollHeight: 600 },
  }

  ;(scroll.props.onScroll as (event: unknown) => void)(event)

  await nextTick()

  // 普通滚动只记录当前位置，不能反向驱动原生滚动属性。
  assert.equal(scroll.props['scroll-top'], 0)

  assert.equal(scroll.props['scroll-left'], 0)

  assert.deepEqual(events, [event])

  app.unmount()
})

test('缓存页面停用时关闭滚动，重新激活后恢复位置，不在激活回调期间操作空节点', async () => {
  const visible = ref(true)
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(KeepAlive, null, {
        default: () => (visible.value ? h(component, { scrollY: true }) : null),
      }),
  })

  app.mount(root)

  await nextTick()

  await new Promise<void>((resolve) => setImmediate(resolve))
  const scroll = find(root, 'scroll-view')!

  ;(scroll.props.onScroll as (event: unknown) => void)({
    detail: { scrollTop: 120, scrollHeight: 600 },
  })

  await nextTick()

  visible.value = false

  await nextTick()

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(scroll.props['scroll-y'], false)

  assert.equal(scroll.props['scroll-top'], 0)

  visible.value = true

  await nextTick()

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(scroll.props['scroll-y'], true)

  assert.equal(scroll.props['scroll-top'], 120)

  app.unmount()
})

test('挂载后立刻卸载会取消异步初始化，不再启用已经卸载的滚动容器', async () => {
  const root = node('root')
  const app = renderer().createApp(component, { scrollY: true })

  app.mount(root)
  const scroll = find(root, 'scroll-view')!

  app.unmount()

  await nextTick()

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(scroll.props['scroll-y'], false)

  assert.equal(find(root, 'scroll-view'), undefined)
})

test('显式滚动指令可重复到同一目标，手动滚动不会回写指令，卸载后停止响应', async () => {
  const root = node('root')
  const exposed = ref<{ scrollTo: (top: number) => Promise<void> } | null>(null)
  const app = renderer().createApp({
    render: () => h(component, { ref: exposed, scrollY: true }),
  })

  app.mount(root)

  await nextTick()

  await new Promise<void>((resolve) => setImmediate(resolve))
  const scroll = find(root, 'scroll-view')!
  const api = exposed.value!

  await api.scrollTo(240)

  await nextTick()

  assert.equal(scroll.props['scroll-top'], 240)

  ;(scroll.props.onScroll as (event: unknown) => void)({
    detail: { scrollTop: 600, scrollHeight: 1200 },
  })

  await nextTick()

  assert.equal(scroll.props['scroll-top'], 240)

  await api.scrollTo(240)

  await nextTick()

  assert.equal(scroll.props['scroll-top'], 240)

  await api.scrollTo(-10)

  await nextTick()

  assert.equal(scroll.props['scroll-top'], 0)

  await api.scrollTo(NaN)

  assert.equal(scroll.props['scroll-top'], 0)

  app.unmount()

  await api.scrollTo(900)

  await nextTick()

  assert.equal(scroll.props['scroll-top'], 0)
})
