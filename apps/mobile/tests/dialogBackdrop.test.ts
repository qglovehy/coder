import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, reactive, ref, type SetupContext } from 'vue'
import { useOutsideDismiss } from '../src/composables/useOutsideDismiss'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

const cases = [
  {
    name: '连接设置',
    backdropCloses: false,
    path: 'pages/workspace/components/connection/ConnectionDialog.vue',
    props: { visible: true, loading: false, connected: true, error: '' },
  },
  {
    name: '项目搜索',
    backdropCloses: true,
    path: 'pages/workspace/components/sidebar/ProjectDialog.vue',
    props: {
      visible: true,
      adding: false,
      projects: [],
      currentProjectId: '',
      name: '',
      path: '',
      page: null,
      browsing: false,
      saving: false,
      error: '',
    },
  },
  {
    name: '项目重命名',
    backdropCloses: false,
    path: 'pages/workspace/components/sidebar/ManagementDialog.vue',
    props: {
      action: 'project',
      target: { id: 'p', name: '项目' },
      loading: false,
      error: '',
    },
  },
  {
    name: '会话重命名',
    backdropCloses: false,
    path: 'pages/workspace/components/sidebar/ManagementDialog.vue',
    props: {
      target: { id: 't', name: '会话' },
      action: 'rename',
      loading: false,
      error: '',
    },
  },
]

for (const platform of ['h5', 'app'] as const) {
  for (const fixture of cases) {
    test(
      platform +
        ' ' +
        fixture.name +
        (fixture.backdropCloses ? ' 点击遮罩关闭' : ' 点击遮罩保留输入') +
        '，关闭按钮仍可关闭',
      async (context) => {
        let closed = 0
        const state = reactive({
          name: '',
          path: '',
          ...fixture.props,
          adding: false,
        })
        const component = compileComponent(
          new URL('../src/' + fixture.path, import.meta.url),
          {
            '@/components/MotionPresence.vue': (
              _props: unknown,
              { slots }: SetupContext,
            ) => h('view', slots.default?.()),
            '@/components/AppIcon.vue': { render: () => null },
            '@/composables/useConnectionAddress': {
              useConnectionAddress: () => ({
                url: ref('ws://computer'),
                switchingLabel: ref('切换地址'),
                rememberAddress: () => {},
                switchAddress: () => {},
              }),
            },
            '@/store/preferences': {
              usePreferencesStore: () => ({ agentToken: 'token' }),
            },
          },
          {
            document: {
              addEventListener: () => {},
              removeEventListener: () => {},
            },
          },
          platform,
        )
        const root = node('root')
        const app = renderer().createApp({
          render: () =>
            h(component, {
              ...state,
              onClose: () => closed++,
              'onUpdate:name': (value: string) => {
                state.name = value
              },
              'onUpdate:path': (value: string) => {
                state.path = value
              },
            }),
        })

        app.mount(root)

        context.after(() => app.unmount())

        if (fixture.name === '连接设置') {
          assert.equal(
            find(root, (item) => item.text.includes('向日葵')),
            undefined,
          )

          assert.ok(find(root, (item) => item.text === '连接电脑'))
        }

        for (const adding of fixture.name === '项目搜索'
          ? [false, true]
          : [false]) {
          state.adding = adding

          await nextTick()
          const input = find(root, 'input')!

          assert.ok(input)

          ;(input.props.onInput as (event: unknown) => void)({
            detail: { value: '尚未提交的输入' },
          })

          await nextTick()
          const backdrop = find(
            root,
            (item) => item.props.class === 'dialog-backdrop',
          )!
          const before = closed

          ;(backdrop.props.onClick as (() => void) | undefined)?.()

          await nextTick()

          assert.equal(closed, before + (fixture.backdropCloses ? 1 : 0))

          assert.equal(find(root, 'input')!.props.value, '尚未提交的输入')

          assert.ok(find(root, (item) => item.props.role === 'dialog'))
        }

        const close = find(root, (item) => item.props.class === 'icon-button')!
        const before = closed

        ;(close.props.onClick as () => void)()

        assert.equal(closed, before + 1)
      },
    )
  }

  test(
    platform + ' 会话归档无输入框时允许遮罩关闭，归档处理中禁止关闭',
    async (context) => {
      const submitted: string[] = []
      const state = reactive({ action: 'rename', loading: false })
      let closed = 0
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/sidebar/ManagementDialog.vue',
          import.meta.url,
        ),
        {
          '@/components/MotionPresence.vue': (
            _props: unknown,
            { slots }: SetupContext,
          ) => h('view', slots.default?.()),
          '@/components/AppIcon.vue': { render: () => null },
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            ...state,
            target: { id: 't', name: '会话' },
            onSubmit: (name: string) => submitted.push(name),
            error: '',
            onClose: () => closed++,
          }),
      })

      app.mount(root)

      context.after(() => app.unmount())
      const backdrop = find(
        root,
        (item) => item.props.class === 'dialog-backdrop',
      )!

      ;(backdrop.props.onClick as () => void)()

      assert.equal(closed, 0)

      const input = find(root, 'input')!
      const enter = input.props[
        platform === 'h5' ? 'onKeydown' : 'onConfirm'
      ] as (event: { key: string }) => void

      const change = input.props.onInput as (event: unknown) => void

      for (const value of ['   ', '一'.repeat(101), '  正常名称  ']) {
        change({
          detail: { value },
          target: { value },
        })

        await nextTick()

        enter({ key: 'Enter' })
      }

      assert.deepEqual(submitted, ['正常名称'])

      state.action = 'archive'

      await nextTick()

      assert.equal(find(root, 'input'), undefined)

      ;(backdrop.props.onClick as () => void)()

      assert.equal(closed, 1)

      state.loading = true

      await nextTick()

      ;(backdrop.props.onClick as () => void)()

      assert.equal(closed, 1)
    },
  )
}

test('输入面板禁用外部点击关闭，展示面板保留外部关闭，两者保留 Escape 并清理监听', (context) => {
  const listeners = new Map<string, EventListener>()
  const originalDocument = Object.getOwnPropertyDescriptor(
    globalThis,
    'document',
  )
  const originalElement = Object.getOwnPropertyDescriptor(globalThis, 'Element')

  class Element {
    /** 模拟点击弹层外部。 */
    closest() {
      return null
    }
  }

  Object.defineProperty(globalThis, 'Element', {
    configurable: true,
    value: Element,
  })

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      addEventListener: (type: string, listener: EventListener) =>
        listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
    },
  })

  context.after(() => {
    for (const [key, descriptor] of [
      ['document', originalDocument],
      ['Element', originalElement],
    ] as const) {
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, key)
      }
    }
  })

  for (const allowOutside of [false, true]) {
    const visible = ref(true)
    const app = renderer().createApp({
      setup: () => {
        useOutsideDismiss(visible, '.panel', allowOutside)

        return () => h('view')
      },
    })

    app.mount(node('root'))

    try {
      listeners.get('pointerdown')!({
        target: new Element(),
      } as unknown as Event)

      assert.equal(visible.value, !allowOutside)

      visible.value = true

      listeners.get('keydown')!({ key: 'Escape' } as unknown as Event)

      assert.equal(visible.value, false)
    } finally {
      app.unmount()
    }

    assert.equal(listeners.size, 0)
  }
})
