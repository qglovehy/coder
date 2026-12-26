import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { h, nextTick, ref } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'

/** 收集按钮文字。
 * @param root 当前渲染节点。
 */
function text(root: HostNode): string {
  return root.text + root.children.map(text).join('')
}

test('基础模式使用真实顶栏和菜单模板，双屏收起工具设置，选中后关闭菜单', async () => {
  const source = readFileSync(
    new URL('../src/pages/workspace/index.vue', import.meta.url),
    'utf8',
  )
  const toolbarStart = source.indexOf('<view class="header-tool-actions">')
  const toolbar = source.slice(
    toolbarStart,
    source.indexOf('</view>', toolbarStart) + 7,
  )
  const menuStart = source.indexOf(
    '<template v-if="collapsedFeaturesOpen && !omniActive">',
  )
  const menu = source.slice(
    menuStart,
    source.indexOf('</template>', menuStart) + 11,
  )
  const handlerStart = source.indexOf('function openCollapsedFeature(')
  const handler = source.slice(
    handlerStart,
    source.indexOf('/** 从执行记录', handlerStart),
  )
  const directory = mkdtempSync(join(tmpdir(), 'coder-header-menu-'))
  const path = join(directory, 'fixture.vue')

  writeFileSync(
    path,
    `<script setup lang="ts">
    import { computed, ref } from 'vue'
    const props = defineProps<{ mode: string }>()
    const mode = computed(() => props.mode)
    const emit = defineEmits<{ select: [name: string] }>()
    const collapsedFeaturesOpen = ref(false)
    const schedulesOpen = ref(false)
    const omniActive = false
    const workspace = { supports: () => true }
    const settingsVisible = false
    const pluginOutlet = ref({ busy: false, opened: false, toggle: () => emit('select', 'tools') })
    const mcpOutlet = ref({ busy: false, toggle: () => emit('select', 'mcp') })
    const collapsedFeaturesPosition = { anchorId: 'anchor', style: ref({ position: 'fixed' }) }
    const AppIcon = { render: () => null }
    const toggleSettings = () => emit('select', 'settings')
    const showOmniFloatingPanel = () => emit('select', 'features')
    const closeOmniFloatingPanel = () => {}
    ${handler}
    </script><template>${toolbar}${menu}</template>`,
  )
  const root = node('root')
  const mode = ref('expanded')
  const events: string[] = []
  const component = compileComponent(pathToFileURL(path))
  const app = renderer().createApp({
    render: () =>
      h(component, {
        mode: mode.value,
        onSelect: (name: string) => events.push(name),
      }),
  })

  app.mount(root)
  const trigger = () =>
    find(
      root,
      (item) => item.props['aria-controls'] === 'collapsed-feature-menu',
    )!
  const popup = () =>
    find(root, (item) => item.props.id === 'collapsed-feature-menu')

  try {
    assert.equal(
      find(root, (item) => item.props['aria-label'] === '打开工具抽屉'),
      undefined,
    )

    assert.equal(
      find(root, (item) => item.props['aria-label'] === '打开设置'),
      undefined,
    )

    for (const [label, event] of [
      ['工具', 'tools'],
      ['设置', 'settings'],
      ['MCP 连接', 'mcp'],
      ['功能清单', 'features'],
      ['定时任务', undefined],
    ]) {
      const openMenu = trigger().props.onClick as () => void

      openMenu()

      await nextTick()

      assert.ok(popup())
      const item = find(
        popup()!,
        (entry) => entry.type === 'button' && text(entry).trim() === label,
      )!

      assert.ok(item, label)

      ;(item.props.onClick as () => void)()

      await nextTick()

      assert.equal(popup(), undefined)

      if (event) {
        assert.equal(events.at(-1), event)
      }
    }

    mode.value = 'compact'

    await nextTick()

    assert.ok(find(root, (item) => item.props['aria-label'] === '打开工具抽屉'))

    assert.ok(find(root, (item) => item.props['aria-label'] === '打开设置'))

    ;(trigger().props.onClick as () => void)()

    await nextTick()

    assert.ok(!text(popup()!).includes('设置'))
    const dismiss = find(
      root,
      (item) => item.props.class === 'collapsed-feature-dismiss',
    )!

    ;(dismiss.props.onClick as (event: unknown) => void)({
      stopPropagation() {},
    })

    await nextTick()

    assert.equal(popup(), undefined)
  } finally {
    app.unmount()

    rmSync(directory, { recursive: true, force: true })
  }
})

test('宽屏 APP 开启监控时显示网速，关闭监控和窄屏时隐藏', () => {
  const source = readFileSync(
    new URL('../src/pages/workspace/index.vue', import.meta.url),
    'utf8',
  )
  const start = source.indexOf('const desktopNetworkVisible = computed(')
  const declaration = source.slice(
    start,
    source.indexOf('const desktopNetworkRates', start),
  )
  const visible = new Function(
    'computed',
    'width',
    'resourceMonitorEnabled',
    declaration + ';return desktopNetworkVisible',
  )

  for (const [width, enabled, expected] of [
    [840, true, true],
    [1200, true, true],
    [390, true, false],
    [840, false, false],
  ]) {
    assert.equal(
      visible(
        (read: () => boolean) => read(),
        { value: width },
        { value: enabled },
      ),
      expected,
    )
  }
})
