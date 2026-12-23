import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, reactive, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useThreadStore } from '../src/store/thread'
import { transport } from '../src/services/transport'
import type {
  RemoteConversation,
  RemotePermissionMode,
} from '../src/types/protocol'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'

/** 构造没有旧权限记录的空闲会话。
 * @param id 会话标识。
 */
function conversation(id: string): RemoteConversation {
  return { id, projectId: 'project', name: id, updatedAt: 1, turns: [] }
}

test('权限保存由电脑确认，失败不切换，其他会话与迟到响应相互隔离', async (context) => {
  setActivePinia(createPinia())
  const store = useThreadStore()

  store.current = conversation('one')
  const request = context.mock.method(
    transport,
    'request',
    async (action: string, payload: Record<string, unknown>) => {
      assert.equal(action, 'thread.permission')

      assert.equal(payload.projectId, 'project')

      assert.equal(payload.threadId, 'one')

      return { threadId: 'one', permissionMode: payload.permissionMode }
    },
  )

  assert.equal(await store.setPermission('ask'), true)

  assert.equal(store.current.permissionMode, 'ask')

  request.mock.mockImplementation(async () => {
    throw new Error('保存失败')
  })

  assert.equal(await store.setPermission('full'), false)

  assert.equal(store.current.permissionMode, 'ask')

  assert.equal(store.error, '保存失败')
  let resolveRequest!: (value: unknown) => void

  request.mock.mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveRequest = resolve
      }),
  )
  const saving = store.setPermission('full')

  assert.equal(store.permissionBusy, true)

  assert.equal(await store.setPermission('ask'), false)

  store.reset()

  store.current = conversation('two')

  resolveRequest({ threadId: 'one', permissionMode: 'full' })

  await saving

  assert.equal(store.current.permissionMode, undefined)

  assert.equal(store.permissionBusy, false)

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'thread.permission',
    payload: { threadId: 'one', permissionMode: 'ask' },
  })

  assert.equal(store.current.permissionMode, undefined)

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'thread.permission',
    payload: { threadId: 'two', permissionMode: 'ask' },
  })

  assert.equal(store.current.permissionMode, 'ask')
})

test('运行中或只读会话不能修改权限', async (context) => {
  setActivePinia(createPinia())
  const store = useThreadStore()
  const request = context.mock.method(transport, 'request', async () => {
    assert.fail('不能发送权限变更')
  })

  store.current = conversation('one')

  store.activeTurnId = 'running'

  assert.equal(await store.setPermission('ask'), false)

  store.activeTurnId = ''

  store.current.readOnly = true

  assert.equal(await store.setPermission('ask'), false)

  assert.equal(request.mock.callCount(), 0)
})

/** 渲染真实权限按钮和弹层。
 * @param platform uni-app 条件编译目标。
 */
function mountPermission(platform: 'app' | 'h5') {
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/composer/PermissionControl.vue',
      import.meta.url,
    ),
    {
      '@/components/AppIcon.vue': { render: () => null },
      '@/components/MotionPresence.vue': {
        props: ['visible'],
        setup:
          (
            props: { visible: boolean },
            { slots }: { slots: { default?: () => unknown } },
          ) =>
          () =>
            props.visible ? h('view', slots.default?.() as []) : null,
      },
      '@/composables/usePopoverPosition': {
        usePopoverPosition: () => ({ anchorId: 'permission', style: ref({}) }),
      },
      '@/composables/useOutsideDismiss': { useOutsideDismiss: () => undefined },
    },
    {},
    platform,
  )
  const state = reactive({
    mode: undefined as RemotePermissionMode | undefined,
    disabled: false,
    busy: false,
    available: true,
    askAvailable: true,
  })
  const changes: RemotePermissionMode[] = []
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        ...state,
        onChange: (mode: RemotePermissionMode) => {
          changes.push(mode)
        },
      }),
  })

  app.mount(root)

  return { root, app, state, changes }
}

/** 点击模板绑定事件。
 * @param element 已渲染按钮。
 */
async function click(element: HostNode) {
  await (element.props.onClick as () => unknown)()

  await nextTick()
}

for (const platform of ['app', 'h5'] as const) {
  test(`${platform} 权限菜单点击外部关闭且不修改权限，重新打开和禁用状态正常`, async () => {
    const { root, state, app, changes } = mountPermission(platform)
    const dismiss = () =>
      find(root, (item) => item.props.class === 'permission-dismiss')
    const trigger = find(root, 'button')!

    try {
      assert.equal(dismiss(), undefined)

      await click(trigger)

      assert.equal(trigger.props['aria-expanded'], true)

      assert.ok(dismiss(), 'APP 需要真实遮罩处理外部点击，不能依赖 H5 文档事件')

      await click(dismiss()!)

      assert.equal(trigger.props['aria-expanded'], false)

      assert.equal(dismiss(), undefined)

      assert.equal(
        find(root, (item) => item.props.class === 'permission-menu'),
        undefined,
      )

      assert.deepEqual(changes, [])

      state.askAvailable = false

      await click(trigger)

      await click(
        find(
          root,
          (item) => item.props.title === '当前 CLI 不支持远程工具审批',
        )!,
      )

      assert.equal(trigger.props['aria-expanded'], true)

      assert.ok(dismiss(), '点击不可用选项不应被当成外部点击')

      assert.deepEqual(changes, [])

      await click(
        find(
          root,
          (item) =>
            item.type === 'button' &&
            item.props.title === '完全访问，操作直接执行',
        )!,
      )

      assert.equal(dismiss(), undefined)

      assert.deepEqual(changes, [], '选择当前权限只收起菜单')

      await click(trigger)

      state.busy = true

      await nextTick()

      assert.equal(dismiss(), undefined, '保存期间关闭菜单时也移除遮罩')

      assert.equal(trigger.props['aria-expanded'], false)
    } finally {
      app.unmount()
    }
  })

  test(`${platform} 会话权限默认完全访问，确认后切换文字，不支持审批时明确禁用`, async () => {
    const { root, state, app, changes } = mountPermission(platform)

    try {
      assert.ok(
        find(root, (item) => item.props['aria-label'] === '会话权限：完全访问'),
      )

      await click(find(root, 'button')!)
      const ask = find(
        root,
        (item) => item.type === 'button' && item.props.title === '操作前询问',
      )!

      await click(ask)

      assert.deepEqual(changes, ['ask'])

      assert.ok(
        find(root, (item) => item.props['aria-label'] === '会话权限：完全访问'),
      )

      state.mode = 'ask'

      await nextTick()

      assert.ok(
        find(
          root,
          (item) => item.props['aria-label'] === '会话权限：操作前询问',
        ),
      )

      state.mode = 'full'

      state.askAvailable = false

      await click(find(root, 'button')!)
      const unavailable = find(
        root,
        (item) =>
          item.type === 'button' &&
          item.props.title === '当前 CLI 不支持远程工具审批',
      )!

      assert.equal(unavailable.props.disabled, true)

      await click(unavailable)

      assert.deepEqual(changes, ['ask'])

      state.busy = true

      await nextTick()

      assert.equal(find(root, 'button')!.props.disabled, true)
    } finally {
      app.unmount()
    }
  })
}
