import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { h, nextTick, ref, type Slots } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'

/** 挂载真实图片预览，隔离尺寸查询与窗口事件，不替换缩放逻辑。
 * @param context 测试生命周期。
 * @param platform 条件编译平台。
 */
function fixture(context: TestContext, platform: 'h5' | 'app') {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const listeners = new Map<string, (event: unknown) => void>()

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      addEventListener: (name: string, handler: (event: unknown) => void) =>
        listeners.set(name, handler),
      removeEventListener: (name: string) => listeners.delete(name),
    },
  })
  const source = ref('zoom-test.png')
  let closes = 0
  const component = compileComponent(
    new URL('../src/components/AttachmentPreview.vue', import.meta.url),
    {
      './AppIcon.vue': { render: () => null },
      './ImageCopyMenu.vue': { render: () => null },
      './MotionPresence.vue': {
        props: ['visible'],
        setup:
          (props: { visible: boolean }, { slots }: { slots: Slots }) =>
          () =>
            props.visible ? h('view', slots.default?.()) : null,
      },
    },
    {
      uni: {
        onWindowResize: () => {},
        offWindowResize: () => {},
        createSelectorQuery: () => {
          const query = {
            in: () => query,
            select: () => query,
            boundingClientRect: () => query,
            exec: (apply: (values: unknown[]) => void) =>
              apply([
                Object.create({ width: 1000, height: 600, left: 100, top: 50 }),
              ]),
          }

          return query
        },
      },
    },
    platform,
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        source: source.value,
        name: 'zoom.png',
        onClose: () => closes++,
      }),
  })

  app.mount(root)

  context.after(() => {
    app.unmount()

    assert.equal(listeners.size, 0)

    if (previous) {
      Object.defineProperty(globalThis, 'window', previous)
    } else {
      Reflect.deleteProperty(globalThis, 'window')
    }
  })

  /** 触发真实模板绑定，补齐触屏和鼠标事件的取消方法。
   * @param target 舞台、图片或关闭按钮。
   * @param event 模板事件属性名。
   * @param values 测试输入坐标或触点。
   */
  async function dispatch(target: HostNode, event: string, values = {}) {
    const callback = target.props[event] as (value: unknown) => void

    assert.ok(callback, event + ' 必须绑定')

    callback({ preventDefault: () => {}, stopPropagation: () => {}, ...values })

    await nextTick()
  }

  return {
    source,
    root,
    listeners,
    dispatch,
    image: () => find(root, 'image')!,
    stage: () =>
      find(root, (item) =>
        String(item.props.class).split(' ').includes('attachment-image-stage'),
      )!,
    closes: () => closes,
    load: async () => {
      await dispatch(find(root, 'image')!, 'onLoad', {
        detail: { width: 1000, height: 600 },
      })

      await nextTick()
    },
  }
}

for (const platform of ['h5', 'app'] as const) {
  test(
    platform + ' 双指围绕中点放大并移动，手势后合成点击不关闭，关闭按钮仍可用',
    async (context) => {
      const f = fixture(context, platform)

      await f.load()

      await f.dispatch(f.stage(), 'onTouchstart', {
        touches: [
          { clientX: 500, clientY: 350 },
          { clientX: 700, clientY: 350 },
        ],
      })

      await f.dispatch(f.stage(), 'onTouchmove', {
        touches: [
          { clientX: 400, clientY: 450 },
          { clientX: 800, clientY: 450 },
        ],
      })

      assert.equal(
        (f.image().props.style as Record<string, string>).transform,
        'translate3d(0px, 100px, 0) scale(2)',
      )

      await f.dispatch(f.stage(), 'onTouchend', { touches: [] })
      const backdrop = find(f.root, (item) =>
        String(item.props.class).includes('dialog-backdrop'),
      )!

      await f.dispatch(backdrop, 'onClick')

      assert.equal(f.closes(), 0)

      await f.dispatch(
        find(f.root, (item) => item.props['aria-label'] === '关闭图片预览')!,
        'onClick',
      )

      assert.equal(f.closes(), 1)
    },
  )

  test(
    platform + ' 缩放限制在一至八倍，放大后单指拖动不能移出图片边界',
    async (context) => {
      const f = fixture(context, platform)

      await f.load()

      await f.dispatch(f.stage(), 'onTouchstart', {
        touches: [
          { clientX: 599, clientY: 350 },
          { clientX: 601, clientY: 350 },
        ],
      })

      await f.dispatch(f.stage(), 'onTouchmove', {
        touches: [
          { clientX: 0, clientY: 350 },
          { clientX: 1200, clientY: 350 },
        ],
      })

      assert.match(
        (f.image().props.style as Record<string, string>).transform,
        new RegExp('scale\\(8\\)$'),
      )

      await f.dispatch(f.stage(), 'onTouchend', {
        touches: [{ clientX: 600, clientY: 350 }],
      })

      await f.dispatch(f.stage(), 'onTouchmove', {
        touches: [{ clientX: 50000, clientY: 50000 }],
      })

      assert.equal(
        (f.image().props.style as Record<string, string>).transform,
        'translate3d(3500px, 2100px, 0) scale(8)',
      )

      await f.dispatch(f.stage(), 'onTouchstart', {
        touches: [
          { clientX: 0, clientY: 350 },
          { clientX: 1200, clientY: 350 },
        ],
      })

      await f.dispatch(f.stage(), 'onTouchmove', {
        touches: [
          { clientX: 599, clientY: 350 },
          { clientX: 601, clientY: 350 },
        ],
      })

      assert.equal(
        (f.image().props.style as Record<string, string>).transform,
        undefined,
      )
    },
  )

  test(
    platform + ' 换图清空旧缩放，未加载或非法输入不产生无效变换',
    async (context) => {
      const f = fixture(context, platform)

      await f.dispatch(f.stage(), 'onWheel', {
        clientX: 600,
        clientY: 350,
        deltaY: -500,
      })

      assert.equal(
        (f.image().props.style as Record<string, string>).transform,
        undefined,
      )

      await f.load()

      await f.dispatch(f.stage(), 'onWheel', {
        clientX: 600,
        clientY: 350,
        deltaY: -500,
      })

      assert.match(
        (f.image().props.style as Record<string, string>).transform,
        new RegExp('scale'),
      )

      f.source.value = 'another.png'

      await nextTick()

      assert.equal(Object.keys(f.image().props.style as object).length, 0)

      await f.dispatch(f.stage(), 'onWheel', {
        clientX: 600,
        clientY: 350,
        deltaY: -500,
      })

      assert.equal(Object.keys(f.image().props.style as object).length, 0)

      await f.dispatch(f.stage(), 'onWheel', {
        clientX: NaN,
        clientY: 350,
        deltaY: -100,
      })

      assert.equal(Object.keys(f.image().props.style as object).length, 0)
    },
  )
}

test('电脑滚轮以光标为锚点缩放，鼠标移出舞台仍可拖动，释放后停止', async (context) => {
  const f = fixture(context, 'h5')

  await f.load()

  await f.dispatch(f.stage(), 'onWheel', {
    clientX: 850,
    clientY: 350,
    deltaY: -Math.log(2) / 0.002,
  })

  assert.equal(
    (f.image().props.style as Record<string, string>).transform,
    'translate3d(-250px, 0px, 0) scale(2)',
  )

  await f.dispatch(f.stage(), 'onMousedown', {
    clientX: 600,
    clientY: 350,
    button: 0,
  })

  f.listeners.get('mousemove')!({ clientX: 50000, clientY: 50000 })

  await nextTick()

  assert.equal(
    (f.image().props.style as Record<string, string>).transform,
    'translate3d(500px, 300px, 0) scale(2)',
  )

  f.listeners.get('mouseup')!({})

  f.listeners.get('mousemove')!({ clientX: 0, clientY: 0 })

  await nextTick()

  assert.equal(
    (f.image().props.style as Record<string, string>).transform,
    'translate3d(500px, 300px, 0) scale(2)',
  )

  await f.dispatch(f.stage(), 'onWheel', {
    clientX: 600,
    clientY: 350,
    deltaY: 500,
    deltaMode: 1,
  })

  assert.equal(
    (f.image().props.style as Record<string, string>).transform,
    undefined,
  )
})
