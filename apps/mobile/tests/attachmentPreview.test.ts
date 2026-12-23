import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref, type Slots } from 'vue'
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
