import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { h, nextTick, ref } from 'vue'
import { useProjectDrag } from '../src/composables/useProjectDrag'
import { node, renderer } from './helpers/componentRenderer'

/** 挂载真实拖动逻辑，模拟带有视口外项目的跨端尺寸查询。
 * @param context 测试清理与虚拟计时器。
 * @param delayed 是否延迟尺寸查询完成。
 */
function fixture(context: TestContext, delayed = false) {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'uni')
  const reordered: string[][] = []
  const scrolled: number[] = []
  const disabled = ref(false)
  let finishQuery: (() => void) | undefined
  let measureRows: ((result: unknown) => void) | undefined
  const contentTop = -300
  const geometry = [
    { top: 100, bottom: 300, left: 0, right: 240, height: 200 },
    { top: contentTop, bottom: 900, left: 0, right: 240, height: 1200 },
    Array.from({ length: 15 }, (_, index) => ({
      top: contentTop + index * 80,
      bottom: contentTop + index * 80 + 32,
      dataset: { projectId: 'p' + index },
    })),
  ]
  const query = {
    in: () => query,
    select: () => query,
    selectAll: (selector: string) => {
      assert.equal(selector, '.sortable-project-heading')

      return query
    },
    boundingClientRect: () => query,
    fields: (_options: unknown, callback: (result: unknown) => void) => {
      measureRows = callback

      return query
    },
    exec: (callback: (result: unknown[]) => void) => {
      finishQuery = () => {
        measureRows?.(geometry[2])

        callback(geometry)
      }

      if (!delayed) {
        finishQuery()
      }
    },
  }

  Object.defineProperty(globalThis, 'uni', {
    configurable: true,
    value: { createSelectorQuery: () => query },
  })
  let drag!: ReturnType<typeof useProjectDrag>
  const app = renderer().createApp({
    setup: () => {
      drag = useProjectDrag(
        () => disabled.value,
        (source, target) => reordered.push([source, target]),
        (top) => scrolled.push(top),
      )

      return () => h('view')
    },
  })

  app.mount(node('root'))

  context.after(() => {
    app.unmount()

    if (previous) {
      Object.defineProperty(globalThis, 'uni', previous)
    } else {
      Reflect.deleteProperty(globalThis, 'uni')
    }
  })

  return {
    drag,
    reordered,
    scrolled,
    disabled,
    finishQuery: () => finishQuery?.(),
  }
}

/** 构造手机触屏事件。
 * @param y 指针纵坐标。
 * @param x 指针横坐标。
 */
function touch(y: number, x = 60) {
  return { touches: [{ clientX: x, clientY: y }] }
}

test('短按和普通滚动不触发排序；长按前滑动、滚动或多指触摸会取消', async (context) => {
  const { drag, reordered } = fixture(context)

  drag.press('p7', touch(276))

  context.mock.timers.tick(200)

  drag.drop()

  context.mock.timers.tick(500)

  await nextTick()

  assert.equal(drag.dragging.value, '')

  assert.equal(drag.consumeClick(), false)

  drag.press('p7', touch(276))

  drag.move(touch(260))

  context.mock.timers.tick(500)

  assert.equal(drag.dragging.value, '')

  drag.press('p7', touch(276))

  drag.onScroll({ detail: { scrollTop: 420 } })

  context.mock.timers.tick(500)

  assert.equal(drag.dragging.value, '')

  drag.press('p7', touch(276))

  drag.move({ touches: [...touch(276).touches, ...touch(200).touches] })

  context.mock.timers.tick(500)

  assert.equal(drag.dragging.value, '')

  assert.deepEqual(reordered, [])
})

test('长按名称后停在顶部会持续滚动到视口外的首项，松手只提交一次并抑制点击', async (context) => {
  const { drag, reordered, scrolled } = fixture(context)
  let prevented = 0

  drag.press('p7', touch(276))

  context.mock.timers.tick(400)

  await nextTick()

  assert.equal(drag.dragging.value, 'p7')

  drag.move({ ...touch(101), preventDefault: () => prevented++ })

  context.mock.timers.tick(1600)

  assert.equal(scrolled.at(-1), 0)

  assert.equal(drag.target.value, 'p0')

  assert.equal(prevented, 1)

  assert.ok(scrolled.every((top) => top >= 0))

  drag.drop()

  drag.drop()

  assert.deepEqual(reordered, [['p7', 'p0']])

  assert.equal(drag.consumeClick(), true)
  const count = scrolled.length

  context.mock.timers.tick(600)

  assert.equal(scrolled.length, count)

  assert.equal(drag.consumeClick(), false)
})

test('底部自动滚动能抵达最后项目；离开横向视口暂停滚动并取消落点', async (context) => {
  const { drag, scrolled, reordered } = fixture(context)

  drag.press('p7', touch(276))

  context.mock.timers.tick(400)

  await nextTick()

  drag.move(touch(299))

  context.mock.timers.tick(2400)

  assert.equal(scrolled.at(-1), 1000)

  assert.equal(drag.target.value, 'p14')

  drag.move(touch(299, 300))
  const count = scrolled.length

  context.mock.timers.tick(1000)

  assert.equal(scrolled.length, count)

  assert.equal(drag.target.value, '')

  drag.move(touch(299))

  drag.drop()

  assert.deepEqual(reordered, [['p7', 'p14']])
})

test('列表被禁用或取消时不提交排序，迟到的尺寸查询不会重启自动滚动', async (context) => {
  const { drag, scrolled, reordered, disabled, finishQuery } = fixture(
    context,
    true,
  )

  drag.press('p7', touch(276))

  context.mock.timers.tick(400)

  await nextTick()

  drag.cancel()

  finishQuery()

  context.mock.timers.tick(1000)

  assert.equal(drag.dragging.value, '')

  assert.deepEqual(scrolled, [])

  drag.press('p7', touch(276))

  context.mock.timers.tick(400)

  await nextTick()

  finishQuery()

  drag.move(touch(101))

  disabled.value = true

  await nextTick()

  drag.drop()

  context.mock.timers.tick(1000)

  assert.equal(drag.dragging.value, '')

  assert.deepEqual(reordered, [])

  assert.deepEqual(scrolled, [])
})

test('鼠标长按名称后由窗口跟踪移动和松手，失焦取消并移除监听', async (context) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const listeners = new Map<
    string,
    (event: { clientX: number; clientY: number }) => void
  >()

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      addEventListener: (
        name: string,
        listener: (event: { clientX: number; clientY: number }) => void,
      ) => listeners.set(name, listener),
      removeEventListener: (name: string) => listeners.delete(name),
    },
  })
  const { drag, reordered } = fixture(context)

  context.after(() => {
    if (previous) {
      Object.defineProperty(globalThis, 'window', previous)
    } else {
      Reflect.deleteProperty(globalThis, 'window')
    }
  })

  drag.press('p7', { clientX: 60, clientY: 276, button: 2 })

  assert.equal(listeners.size, 0)

  drag.press('p7', { clientX: 60, clientY: 276, button: 0 })

  context.mock.timers.tick(400)

  await nextTick()

  listeners.get('mousemove')!({ clientX: 60, clientY: 101 })

  context.mock.timers.tick(1600)

  listeners.get('mouseup')!({ clientX: 60, clientY: 101 })

  assert.deepEqual(reordered, [['p7', 'p0']])

  assert.equal(listeners.size, 0)

  drag.press('p7', { clientX: 60, clientY: 276, button: 0 })

  context.mock.timers.tick(400)

  await nextTick()

  listeners.get('blur')!({ clientX: 0, clientY: 0 })

  assert.equal(drag.dragging.value, '')

  assert.equal(listeners.size, 0)

  assert.equal(reordered.length, 1)
})
