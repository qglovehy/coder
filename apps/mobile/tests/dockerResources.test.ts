import assert from 'node:assert/strict'
import test from 'node:test'
import { defineComponent, h, nextTick } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'
import type { RemoteMemory } from '@coder/protocol/computerMemory'

test('资源面板在服务器与容器间切换，内存、系统进程和容器进程保持各自范围', async () => {
  const snapshot: RemoteMemory = {
    scope: 'container',
    totalBytes: 256 * 1024 ** 2,
    availableBytes: 192 * 1024 ** 2,
    bandwidth: null,
    network: null,
    updatedAt: 1,
    host: {
      scope: 'host',
      osName: 'CentOS Stream 9',
      totalBytes: 8 * 1024 ** 3,
      availableBytes: 2 * 1024 ** 3,
      bandwidth: null,
      network: null,
      updatedAt: 1,
    },
  }
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/memory/ComputerResourceDetails.vue',
      import.meta.url,
    ),
    {
      '@/components/AppFormDialog.vue': defineComponent({
        props: { title: { type: String, default: '' } },
        setup:
          (props, { slots }) =>
          () =>
            h('view', [
              h('text', { role: 'heading' }, props.title),
              slots.default?.(),
            ]),
      }),
      '@/components/AppIcon.vue': { render: () => null },
    },
  )
  const root = node('root')
  const app = renderer().createApp(component, {
    visible: true,
    snapshot,
    readProcesses: async () => ({
      serverTop: [{ pid: 90, name: 'host-database', rssBytes: 1024 }],
      hostTop: [{ pid: 1, name: 'container-service', rssBytes: 512 }],
      coderTop: null,
      treeRssBytes: null,
      treeProcessCount: null,
      sessions: [],
      updatedAt: 1,
    }),
  })

  app.mount(root)

  try {
    await new Promise<void>((ready) => setImmediate(ready))

    assert.ok(find(root, (entry) => entry.text === '服务器资源'))

    assert.ok(find(root, (entry) => entry.text === '75%'))
    const processes = find(
      root,
      (entry) =>
        entry.type === 'button' && entry.props['aria-label'] === '进程',
    )!

    ;(processes.props.onClick as () => void)()

    await nextTick()

    assert.ok(find(root, (entry) => entry.text === 'host-database'))

    assert.equal(
      find(root, (entry) => entry.text === 'container-service'),
      undefined,
    )
    const container = find(
      root,
      (entry) => entry.type === 'button' && entry.props['aria-label'] === '容器',
    )!

    ;(container.props.onClick as () => void)()

    await nextTick()

    assert.ok(find(root, (entry) => entry.text === '容器资源'))

    assert.ok(find(root, (entry) => entry.text === '25%'))

    assert.ok(find(root, (entry) => entry.text === 'container-service'))

    assert.equal(
      find(root, (entry) => entry.text === 'host-database'),
      undefined,
    )
  } finally {
    app.unmount()
  }
})
