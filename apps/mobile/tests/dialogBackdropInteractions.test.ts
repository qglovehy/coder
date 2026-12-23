import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { h, nextTick, ref, type SetupContext } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

const cases: {
  name: string
  path: string
  busy?: 'saving' | 'loading'
  props: Record<string, unknown>
}[] = [
  {
    name: '未连接时的连接弹窗',
    path: 'connection/ConnectionDialog',
    props: { connected: false, error: '' },
  },
  {
    name: '已连接时的连接弹窗',
    path: 'connection/ConnectionDialog',
    props: { connected: true, error: '' },
  },
  {
    name: '项目选择',
    path: 'sidebar/ProjectDialog',
    busy: 'saving',
    props: {
      adding: false,
      projects: [],
      currentProjectId: '',
      name: '',
      path: '',
      page: null,
      browsing: false,
      error: '',
    },
  },
  {
    name: '添加项目',
    path: 'sidebar/ProjectDialog',
    busy: 'saving',
    props: {
      adding: true,
      projects: [],
      currentProjectId: '',
      name: '',
      path: '',
      page: null,
      browsing: false,
      error: '',
    },
  },
  {
    name: '会话归档',
    path: 'sidebar/ManagementDialog',
    busy: 'loading',
    props: {
      target: { id: 'thread', name: '会话' },
      action: 'archive',
      error: '',
    },
  },
]

for (const platform of ['h5', 'app'] as const) {
  for (const scenario of cases) {
    test(
      platform + ' ' + scenario.name + '遵循遮罩关闭规则，拖选内容不误关',
      async (context) => {
        setActivePinia(createPinia())
        const visible = ref(true)
        const busy = ref(false)
        let closed = 0
        const component = compileComponent(
          new URL(
            '../src/pages/workspace/components/' + scenario.path + '.vue',
            import.meta.url,
          ),
          {
            '@/components/MotionPresence.vue': (
              props: { visible: boolean },
              { slots }: SetupContext,
            ) => (props.visible ? h('view', slots.default?.()) : null),
            '@/components/AppIcon.vue': { render: () => null },
            '@/components/AppInput.vue': { render: () => h('input') },
            '@/components/AppScrollView.vue': (
              _props: unknown,
              { slots }: SetupContext,
            ) => h('view', slots.default?.()),
            './DirectoryPicker.vue': { render: () => null },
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
              ...scenario.props,
              visible: visible.value,
              project:
                visible.value && 'project' in scenario.props
                  ? scenario.props.project
                  : null,
              target:
                visible.value && 'target' in scenario.props
                  ? scenario.props.target
                  : null,
              ...(scenario.busy ? { [scenario.busy]: busy.value } : {}),
              loading: scenario.busy === 'loading' && busy.value,
              onClose: () => {
                closed++

                visible.value = false
              },
            }),
        })

        app.mount(root)

        context.after(() => app.unmount())
        const backdrop = find(
          root,
          (item) => item.props.class === 'dialog-backdrop',
        )!
        const content = find(root, (item) => item.props.role === 'dialog')!
        let stopped = false

        assert.ok(backdrop)

        ;(content.props.onClick as (event: unknown) => void)({
          stopPropagation: () => {
            stopped = true
          },
        })

        assert.equal(stopped, true)

        assert.equal(closed, 0)

        if (scenario.busy) {
          busy.value = true

          await nextTick()

          ;(backdrop.props.onClick as () => void)()

          assert.equal(closed, 0, '保存或归档执行中保留原有关闭保护')

          busy.value = false

          await nextTick()
        }

        const clickBackdrop = backdrop.props.onClick as () => void

        if (scenario.path === 'connection/ConnectionDialog') {
          assert.equal(
            clickBackdrop,
            undefined,
            '连接表单不处理遮罩点击，拖选结束落在遮罩也不关闭',
          )

          assert.equal(closed, 0)

          assert.ok(find(root, (item) => item.props.role === 'dialog'))

          return
        }

        clickBackdrop()

        await nextTick()

        assert.equal(closed, 1)

        assert.equal(
          find(root, (item) => item.props.role === 'dialog'),
          undefined,
        )
      },
    )
  }
}
