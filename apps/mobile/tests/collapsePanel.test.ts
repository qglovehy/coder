import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

/** 编译真实折叠组件，仅替换不参与展开行为的图标。 */
function collapseComponent() {
  return compileComponent(
    new URL('../src/components/CollapsePanel.vue', import.meta.url),
    {
      './AppIcon.vue': { render: () => null },
    },
  )
}

test('未传 expanded 的折叠组件点击后显示真实 diff，再次点击关闭', async () => {
  const root = node('root')
  const diff = 'diff --git a/app.ts b/app.ts\n-old\n+new'
  const app = renderer().createApp({
    render: () =>
      h(collapseComponent(), { title: '查看本轮代码变更' }, () =>
        h('code', diff),
      ),
  })

  app.mount(root)
  const button = find(root, 'button')!

  assert.equal(button.props['aria-expanded'], false)

  assert.equal(find(root, 'code'), undefined)

  ;(button.props.onClick as () => void)()

  await nextTick()

  assert.equal(button.props['aria-expanded'], true)

  assert.equal(find(root, 'code')?.text, diff)

  ;(button.props.onClick as () => void)()

  await nextTick()

  assert.equal(button.props['aria-expanded'], false)

  app.unmount()
})

test('受控展开回调同步父级状态，虚拟列表重挂载时仍显示代码变更', async () => {
  const root = node('root')
  const expanded = ref(false)
  const panel = collapseComponent()
  const parent = {
    render: () =>
      h(
        panel,
        {
          title: '查看本轮代码变更',
          expanded: expanded.value,
          'onUpdate:expanded': (value: boolean) => {
            expanded.value = value
          },
        },
        () => h('code', '+updated'),
      ),
  }
  const app = renderer().createApp(parent)

  app.mount(root)

  ;(find(root, 'button')!.props.onClick as () => void)()

  await nextTick()

  assert.equal(expanded.value, true)

  assert.equal(find(root, 'code')?.text, '+updated')

  app.unmount()

  const remounted = renderer().createApp(parent)

  remounted.mount(root)

  assert.equal(find(root, 'button')?.props['aria-expanded'], true)

  assert.equal(find(root, 'code')?.text, '+updated')

  remounted.unmount()
})
