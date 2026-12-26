import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, provide, ref, shallowRef, type Slots } from 'vue'
import {
  attachmentPreviewTarget,
  type AttachmentPreviewRequest,
} from '../src/services/attachmentPreview'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'

/** Dispatch a click through the rendered tree, including stopPropagation.
 * @param target Clicked image, backdrop or control.
 */
function click(target: HostNode) {
  let stopped = false
  const event = {
    stopPropagation: () => {
      stopped = true
    },
  }

  for (
    let current: HostNode | null = target;
    current && !stopped;
    current = current.parent
  ) {
    const handler = current.props.onClick as
      ((event: unknown) => void) | undefined

    handler?.(event)
  }
}

test('App 附件预览渲染在工作区根层，长按提供复制，关闭后通知原消息', async (t) => {
  const source = ref('data:image/png;base64,YWJjZA==')
  const target = shallowRef<AttachmentPreviewRequest>()
  const menus: string[][] = []
  let chooseCopy: (() => Promise<void>) | undefined
  const uni = {
    onWindowResize: () => {},
    offWindowResize: () => {},
    showActionSheet: ({ itemList, success }: {
      itemList: string[]
      success: (value: { tapIndex: number }) => Promise<void>
    }) => {
      menus.push(itemList)

      chooseCopy = () => success({ tapIndex: 0 })
    },
  }

  const previousUni = Object.getOwnPropertyDescriptor(globalThis, 'uni')

  Object.defineProperty(globalThis, 'uni', { configurable: true, value: uni })

  t.after(() => {
    if (previousUni) {
      Object.defineProperty(globalThis, 'uni', previousUni)
    } else {
      Reflect.deleteProperty(globalThis, 'uni')
    }
  })
  const component = compileComponent(
    new URL('../src/components/AttachmentPreview.vue', import.meta.url),
    {
      './AppIcon.vue': { render: () => null },
      './MotionPresence.vue': {
        props: ['visible'],
        setup: (props: { visible: boolean }, { slots }: { slots: Slots }) =>
          () => (props.visible ? h('view', slots.default?.()) : null),
      },
    },
    { uni },
    'app',
  )
  const root = node('root')
  const app = renderer().createApp({
    setup() {
      provide(attachmentPreviewTarget, target)

      return () => [
        h('view', { class: 'message-bubble' }, [
          h(component, {
            source: source.value,
            name: 'image.png',
            onClose: () => {
              source.value = ''
            },
          }),
        ]),
        h(component, {
          source: target.value?.source || '',
          name: target.value?.name || '',
          fullscreen: true,
          onClose: () => target.value?.close(),
        }),
      ]
    },
  })

  app.mount(root)

  try {
    await nextTick()
    const bubble = find(root, (item) => item.props.class === 'message-bubble')!

    assert.equal(find(bubble, 'image'), undefined)
    const overlay = find(root, (item) =>
      String(item.props.class).includes('attachment-preview-fullscreen'),
    )!
    const image = find(overlay, 'image')!
    const longPress = image.props.onLongpress as (event: unknown) => void

    longPress({ stopPropagation() {} })

    assert.deepEqual(menus, [['复制图片']])

    assert.ok(chooseCopy)

    click(find(overlay, (item) => item.props['aria-label'] === '关闭图片预览')!)

    await nextTick()

    await chooseCopy()

    assert.equal(source.value, '')

    assert.equal(target.value, undefined)

    assert.equal(find(root, 'image'), undefined)
  } finally {
    app.unmount()
  }
})

for (const platform of ['h5', 'app'] as const) {
  test(
    platform +
      ' 图片内容不关闭预览，图片周围留白和外层遮罩均可关闭，调整窗口后重新适配',
    async () => {
      let closes = 0
      let bounds = { width: 1000, height: 600 }
      let resize: (() => Promise<void>) | undefined
      let removed = false
      const source = ref('portrait.png')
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
            onWindowResize: (listener: () => Promise<void>) => {
              resize = listener
            },
            offWindowResize: (listener: () => Promise<void>) => {
              removed = listener === resize
            },
            createSelectorQuery: () => {
              const query = {
                in: () => query,
                select: (selector: string) => {
                  assert.equal(selector, '.attachment-image-stage')

                  return query
                },
                boundingClientRect: () => query,
                exec: (apply: (results: unknown[]) => void) => apply([bounds]),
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
            name: 'picture.png',
            onClose: () => {
              closes++

              source.value = ''
            },
          }),
      })

      app.mount(root)

      try {
        const image = find(root, 'image')!

        await (image.props.onLoad as (event: unknown) => Promise<void>)({
          detail: { width: 400, height: 800 },
        })

        await nextTick()

        await nextTick()

        assert.deepEqual(JSON.parse(JSON.stringify(image.props.style)), {
          width: '300px',
          height: '600px',
        })

        click(image)

        assert.equal(closes, 0)

        bounds = { width: 200, height: 500 }

        await resize!()

        await nextTick()

        assert.deepEqual(JSON.parse(JSON.stringify(image.props.style)), {
          width: '200px',
          height: '400px',
        })

        click(image.parent!)

        await nextTick()

        assert.equal(closes, 1)

        assert.equal(find(root, 'image'), undefined)

        source.value = 'landscape.png'

        await nextTick()

        const backdrop = find(root, (entry) =>
          String(entry.props.class).includes('dialog-backdrop'),
        )!

        click(backdrop)

        await nextTick()

        assert.equal(closes, 2)

        source.value = 'another.png'

        await nextTick()

        click(
          find(root, (entry) => entry.props['aria-label'] === '关闭图片预览')!,
        )

        await nextTick()

        assert.equal(closes, 3)
      } finally {
        app.unmount()
      }

      assert.equal(removed, true)
    },
  )
}
