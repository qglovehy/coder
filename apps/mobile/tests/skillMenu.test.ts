import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, reactive } from 'vue'
import type { RemoteSkill } from '../src/types/protocol'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

for (const platform of ['h5', 'app'] as const) {
  test(
    platform +
      ' 技能菜单左侧展示名称、右侧展示英文标识，保留选择、滚动与异常反馈',
    async () => {
      const state = reactive({
        visible: true,
        loading: false,
        error: '',
        activeIndex: 0,
        skills: [
          {
            name: 'backend-code-zip',
            displayName: '后端源码打包',
            description: '导出后端源码',
            path: 'C:/skills/backend/SKILL.md',
            enabled: true,
          },
          {
            name: 'desktop-lock',
            displayName: '锁屏',
            description: '锁定电脑',
            path: 'C:/skills/lock/SKILL.md',
            enabled: false,
          },
          {
            name: 'compact',
            displayName: '压缩上下文',
            description: '保留任务信息',
            path: '',
            enabled: false,
          },
        ] as RemoteSkill[],
      })
      const selected: RemoteSkill[] = []
      let retries = 0
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/composer/SkillMenu.vue',
          import.meta.url,
        ),
        {
          '@/components/AppIcon.vue': {
            props: ['name'],
            setup: (props: { name: string }) => () =>
              h('icon', { name: props.name }),
          },
          '@/components/MotionPresence.vue': {
            props: ['visible'],
            setup:
              (
                props: { visible: boolean },
                { slots }: { slots: { default?: () => unknown } },
              ) =>
              () =>
                props.visible ? h('view', slots.default?.()) : null,
          },
          '@/components/AppScrollView.vue': {
            setup:
              (_: unknown, { slots }: { slots: { default?: () => unknown } }) =>
              () =>
                h('scroll-view', slots.default?.()),
          },
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            ...state,
            onSelect: (skill: RemoteSkill) => selected.push(skill),
            onRetry: () => retries++,
          }),
      })

      app.mount(root)

      try {
        const option = find(
          root,
          (entry) => entry.props.id === 'skill-option-0',
        )!

        assert.equal(option.props.title, 'backend-code-zip\n导出后端源码')

        assert.equal(option.props['aria-selected'], true)

        assert.equal(
          find(option, (entry) => entry.text === '后端源码打包')?.type,
          'text',
        )

        assert.equal(
          find(option, (entry) => entry.text === 'backend-code-zip')?.props
            .class,
          'skill-id',
        )

        for (const [index, skill] of state.skills.entries()) {
          const row = find(
            root,
            (entry) => entry.props.id === 'skill-option-' + index,
          )!

          assert.equal(row.children.at(-1)?.text, skill.name)
        }

        assert.equal(
          find(option, (entry) => entry.text === '导出后端源码'),
          undefined,
        )

        ;(option.props.onClick as () => void)()

        assert.deepEqual(selected, [state.skills[0]])

        assert.equal(
          find(root, (entry) => entry.props.id === 'skill-option-1')?.props
            .disabled,
          true,
        )

        assert.ok(find(root, (entry) => entry.text === '已禁用'))

        assert.ok(find(root, (entry) => entry.text === '当前不可用'))

        state.activeIndex = 1

        await nextTick()

        assert.equal(
          find(root, 'scroll-view')?.props['scroll-into-view'],
          'skill-option-1',
        )

        state.skills = []

        await nextTick()

        assert.ok(find(root, (entry) => entry.text === '没有匹配的技能'))

        state.loading = true

        await nextTick()

        assert.ok(find(root, (entry) => entry.text === '正在读取电脑上的技能…'))

        assert.equal(
          find(root, (entry) => entry.text === '没有匹配的技能'),
          undefined,
        )

        state.loading = false

        state.error = '读取失败'

        await nextTick()

        const retry = find(root, 'button')!

        assert.match(retry.text, new RegExp('读取失败.*点击重试'))

        ;(retry.props.onClick as () => void)()

        assert.equal(retries, 1)

        state.visible = false

        await nextTick()

        assert.equal(find(root, 'button'), undefined)
      } finally {
        app.unmount()
      }
    },
  )
}
