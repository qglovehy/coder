import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, reactive } from 'vue'
import type { RemoteItem } from '../src/types/protocol'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

/** 创建带截图的操作步骤。
 * @param id 步骤和图片标识。
 */
function step(id: string): RemoteItem {
  return {
    id,
    type: 'mcpToolCall',
    text: '电脑操作 · ' + id,
    attachments: [
      { id, name: id + '.jpg', kind: 'image', mime: 'image/jpeg', size: 100 },
    ],
  }
}

test('上下轮播保持单张大图，支持按钮及滑动切换，新截图始终跟随执行进度', async () => {
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/chat/ScreenshotCarousel.vue',
      import.meta.url,
    ),
    {
      '@/components/AppCarousel.vue': compileComponent(
        new URL('../src/components/AppCarousel.vue', import.meta.url),
        { './AppIcon.vue': { render: () => null } },
      ),
      './MessageAttachments.vue': {
        props: { files: Array, screenshots: Boolean, projectId: String },
        /** 暴露真实传给大图附件组件的属性。 */
        render() {
          return h('attachment', this.$props)
        },
      },
    },
  )
  const state = reactive({
    items: [step('1'), step('2')],
    projectId: 'project',
  })
  const root = node('root')
  const app = renderer().createApp({ render: () => h(component, state) })

  app.mount(root)

  /** 读取当前大图，检查最多只预加载相邻两页。 */
  function displayed() {
    const attachments = root.children.flatMap(
      function collect(entry): typeof root.children {
        return [
          ...(entry.type === 'attachment' ? [entry] : []),
          ...entry.children.flatMap(collect),
        ]
      },
    )

    assert.ok(attachments.length <= 3)

    const swiper = find(root, 'swiper')!
    const page = swiper.children.filter(
      (entry) => entry.type === 'swiper-item',
    )[Number(swiper.props.current)]
    const attachment = find(page, 'attachment')!

    assert.equal(attachment.props.screenshots, true)

    return (attachment.props.files as { id: string }[])[0].id
  }

  /** 点击轮播按钮。
   * @param label 按钮的无障碍名称。
   */
  async function click(label: string) {
    const button = find(root, (entry) => entry.props['aria-label'] === label)!

    ;(button.props.onClick as () => void)()

    await nextTick()
  }

  assert.equal(displayed(), '2')

  assert.equal(find(root, 'swiper')?.props.vertical, true)

  assert.equal(
    find(root, (entry) => entry.props['aria-label'] === '下一张操作截图')?.props
      .disabled,
    true,
  )

  await click('上一张操作截图')

  assert.equal(displayed(), '1')

  assert.equal(
    find(root, (entry) => entry.props['aria-label'] === '上一张操作截图')?.props
      .disabled,
    true,
  )

  state.items.push(step('3'))

  await nextTick()

  assert.equal(displayed(), '3')

  assert.ok(find(root, (entry) => entry.text === '3 / 3'))

  await click('上一张操作截图')

  state.items[2].text = '操作状态更新'

  await nextTick()

  assert.equal(displayed(), '2')

  ;(find(root, 'swiper')!.props.onChange as (event: unknown) => void)({
    detail: { current: 2, source: 'touch' },
  })

  await nextTick()

  assert.equal(displayed(), '3')

  state.items.push(step('4'))

  await nextTick()

  assert.equal(displayed(), '4')

  state.items = [step('only')]

  await nextTick()

  assert.equal(displayed(), 'only')

  assert.equal(find(root, 'button'), undefined)

  state.items = []

  await nextTick()

  assert.equal(find(root, 'swiper'), undefined)

  app.unmount()
})
