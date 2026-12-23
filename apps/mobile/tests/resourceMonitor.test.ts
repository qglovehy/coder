import assert from 'node:assert/strict'
import test from 'node:test'
import { nextTick, ref } from 'vue'
import type { ResourceMonitorStatus } from '@coder/protocol/computerMemory'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

for (const platform of ['h5', 'app'] as const) {
  test(platform + ' 资源开关及读取间隔使用电脑返回的状态', async () => {
    const component = compileComponent(
      new URL(
        '../src/pages/workspace/components/settings/ResourceMonitorSetting.vue',
        import.meta.url,
      ),
      {},
      {},
      platform,
    )
    const status = ref<ResourceMonitorStatus>({
      enabled: true,
      intervalSeconds: 30,
    })
    const changes: ResourceMonitorStatus[] = []
    const monitor = {
      status,
      saving: ref(false),
      error: ref(''),
      /** 模拟电脑持久化后返回的设置。
       * @param value 前端提交的设置。
       */
      configure(value: ResourceMonitorStatus) {
        changes.push({ ...value })

        status.value = value
      },
    }
    const root = node('root')
    const app = renderer().createApp(component, { monitor })

    app.mount(root)

    try {
      const toggle = find(root, (entry) => entry.props.role === 'switch')!
      const input = find(
        root,
        (entry) => entry.props['aria-label'] === '读取间隔（秒）',
      )!
      const save = find(
        root,
        (entry) => entry.type === 'button' && entry.props.role !== 'switch',
      )!

      assert.equal(input.props.value, '30')

      assert.equal(toggle.props['aria-checked'], true)

      ;(toggle.props.onClick as () => void)()

      await nextTick()

      assert.equal(toggle.props['aria-checked'], false)

      assert.deepEqual(changes[0], { enabled: false, intervalSeconds: 30 })

      ;(input.props.onInput as (event: object) => void)({
        detail: { value: '0' },
      })

      await nextTick()

      assert.equal(save.props.disabled, true)

      ;(input.props.onInput as (event: object) => void)({
        detail: { value: '1' },
      })

      await nextTick()

      assert.equal(save.props.disabled, false)

      ;(save.props.onClick as () => void)()

      await nextTick()

      assert.deepEqual(changes[1], { enabled: false, intervalSeconds: 1 })
    } finally {
      app.unmount()
    }
  })
}
