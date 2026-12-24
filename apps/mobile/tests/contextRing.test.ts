import assert from 'node:assert/strict'
import test from 'node:test'
import { defineComponent, h, nextTick, ref } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'
import type { RemoteContextUsage } from '../src/types/protocol'
import {
  themeValue,
  type ThemeName,
  type ThemeToken,
} from '../src/services/theme'
import { Resvg } from '@resvg/resvg-js'
import type { HostNode } from './helpers/componentRenderer'

/** 用测试主题运行与工具栏共用的上下文图标。
 * @param platform 当前条件编译平台。
 * @param theme 当前的主题名称。
 */
function compileUsageIcon(
  platform: 'h5' | 'app',
  theme = ref<ThemeName>('dark'),
) {
  return compileComponent(
    new URL(
      '../src/pages/workspace/components/composer/ContextUsageIcon.vue',
      import.meta.url,
    ),
    {
      '@/composables/useTheme': {
        useTheme: () => ({
          name: theme,
          value: (token: ThemeToken) => themeValue(theme.value, token),
        }),
      },
    },
    {},
    platform,
  )
}

/** 读取实际绘制的进度属性，App 同时验证图片能被 SVG 渲染器解析。
 * @param root 组件渲染树。
 * @param platform 当前条件编译平台。
 */
function progressRing(root: HostNode, platform: 'h5' | 'app') {
  if (platform === 'h5') {
    return find(root, (item) => item.props.class === 'context-progress')
  }

  assert.equal(find(root, 'svg'), undefined)
  const source = String(find(root, 'image')!.props.src)

  assert.ok(source.startsWith('data:image/svg+xml,'))
  const svg = decodeURIComponent(source.slice(source.indexOf(',') + 1))

  assert.ok(new Resvg(svg).render().asPng().length > 0)
  const circles = [...svg.matchAll(new RegExp('<circle\\s+([^>]+)\\/>', 'g'))]

  if (circles.length < 2) {
    return undefined
  }

  return {
    props: Object.fromEntries(
      [...circles[1][1].matchAll(new RegExp('([\\w-]+)="([^"]*)"', 'g'))].map(
        (match) => [match[1], match[2]],
      ),
    ),
  }
}

for (const platform of ['h5', 'app'] as const) {
  test(
    platform + ' 底栏短弧在压缩期间保持实际用量，不旋转或绘制整圈',
    async () => {
      const root = node('root')
      const percentage = ref(35)
      const component = compileUsageIcon(platform)
      const app = renderer().createApp({
        render: () =>
          h(component, {
            arc: true,
            compacting: true,
            percentage: percentage.value,
          }),
      })

      app.mount(root)

      try {
        const graphic = find(root, platform === 'h5' ? 'svg' : 'image')!

        assert.doesNotMatch(String(graphic.props.class), new RegExp('spinning'))

        if (platform === 'h5') {
          assert.equal(find(graphic, 'circle'), undefined)
          const fill = progressRing(root, platform)!

          assert.equal(fill.type, 'path')

          assert.ok(
            Math.abs(
              Number(fill.props['stroke-dashoffset']) /
                Number(fill.props['stroke-dasharray']) - 0.65,
            ) < 0.00001,
          )
        } else {
          const svg = decodeURIComponent(
            String(graphic.props.src).split(',')[1],
          )
          const length = Number(
            new RegExp('stroke-dasharray="([^"]+)"').exec(svg)?.[1],
          )
          const offset = Number(
            new RegExp('stroke-dashoffset="([^"]+)"').exec(svg)?.[1],
          )

          assert.doesNotMatch(svg, new RegExp('<circle'))

          assert.equal((svg.match(new RegExp('<path ', 'g')) ?? []).length, 2)

          assert.ok(Math.abs(offset / length - 0.65) < 0.00001)

          assert.ok(new Resvg(svg).render().asPng().length > 0)
        }

        percentage.value = 0

        await nextTick()

        if (platform === 'h5') {
          assert.equal(progressRing(root, platform), undefined)
        } else {
          assert.doesNotMatch(
            decodeURIComponent(String(graphic.props.src)),
            new RegExp('stroke-dashoffset'),
          )
        }
      } finally {
        app.unmount()
      }
    },
  )

  test(
    platform + ' 上下文仅有 token 数时展示真实用量，窗口推送及压缩后实时刷新',
    async () => {
      const usage = ref<RemoteContextUsage | null>(null)
      const compactAvailable = ref(false)
      const canCompact = ref(true)
      let compactRequests = 0
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/composer/ContextRing.vue',
          import.meta.url,
        ),
        {
          '@/components/MotionPresence.vue': defineComponent({
            props: { visible: Boolean },
            setup:
              (props, { slots }) =>
              () =>
                props.visible ? h('view', slots.default?.()) : null,
          }),
          '@/composables/usePopoverPosition': {
            usePopoverPosition: () => ({ anchorId: 'context', style: ref({}) }),
          },
          '@/composables/useOutsideDismiss': { useOutsideDismiss: () => {} },
          './ContextUsageIcon.vue': compileUsageIcon(platform),
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            usage: usage.value,
            compacting: false,
            canCompact: canCompact.value,
            compactAvailable: compactAvailable.value,
            onCompact: () => {
              compactRequests++
            },
          }),
      })

      app.mount(root)

      try {
        const compactAction = () =>
          find(root, (item) =>
            String(item.props.class).split(' ').includes('compact-action'),
          )
        const trigger = find(root, 'button')!

        assert.equal(trigger.props['aria-label'], '上下文用量 · 暂无统计')

        ;(trigger.props.onClick as () => void)()

        await nextTick()

        assert.ok(find(root, (item) => item.text.includes('尚未提供统计')))

        assert.equal(compactAction(), undefined)

        compactAvailable.value = true

        await nextTick()
        const compactButton = compactAction()!

        assert.ok(compactButton)

        assert.equal(compactButton.props.disabled, false)

        ;(compactButton.props.onClick as () => void)()

        assert.equal(compactRequests, 1)

        ;(trigger.props.onClick as () => void)()

        canCompact.value = false

        await nextTick()
        const disabledButton = compactAction()!

        assert.equal(disabledButton.props.disabled, true)

        ;(disabledButton.props.onClick as () => void)()

        assert.equal(compactRequests, 1)

        compactAvailable.value = false

        await nextTick()

        for (const tokens of [0, 204100, 30000]) {
          usage.value = {
            usedTokens: tokens,
            contextWindow: null,
            updatedAt: 1,
          }

          await nextTick()
          const formatted =
            tokens === 204100 ? '204.1k' : tokens === 0 ? '0' : '30k'

          assert.equal(
            trigger.props['aria-label'],
            '上下文用量 · 已用 ' + formatted + ' token',
          )

          assert.ok(
            find(root, (item) => item.text === '已用 ' + formatted + ' token'),
          )

          assert.ok(find(root, (item) => item.text === '窗口上限未提供'))

          assert.equal(progressRing(root, platform), undefined)

          assert.equal(
            find(root, (item) => item.text.includes('暂无窗口统计')),
            undefined,
          )
        }

        usage.value = {
          usedTokens: 204100,
          contextWindow: 256000,
          updatedAt: 2,
        }

        await nextTick()

        assert.equal(trigger.props['aria-label'], '上下文用量 · 80% 已用')

        assert.ok(
          find(root, (item) => item.text === '已用 204.1k token，共 256k'),
        )

        usage.value = { usedTokens: 19257, contextWindow: 256000, updatedAt: 3 }

        await nextTick()

        assert.equal(trigger.props['aria-label'], '上下文用量 · 8% 已用')

        assert.ok(
          find(root, (item) => item.text === '已用 19.3k token，共 256k'),
        )

        assert.equal(
          find(root, (item) => item.text === '窗口上限未提供'),
          undefined,
        )

        for (const usedTokens of [-1, NaN, Infinity]) {
          usage.value = { usedTokens, contextWindow: 256000, updatedAt: 4 }

          await nextTick()

          assert.equal(trigger.props['aria-label'], '上下文用量 · 暂无统计')
        }
      } finally {
        app.unmount()
      }
    },
  )

  test(
    platform +
      ' 上下文环使用连续圆弧描边，零值与未知值不绘制假进度，异常值不溢出',
    async () => {
      const usage = ref<RemoteContextUsage | null>(null)
      const theme = ref<ThemeName>('dark')
      const compacting = ref(false)
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/composer/ContextRing.vue',
          import.meta.url,
        ),
        {
          '@/components/MotionPresence.vue': { render: () => null },
          '@/composables/usePopoverPosition': {
            usePopoverPosition: () => ({ anchorId: 'context', style: ref({}) }),
          },
          '@/composables/useOutsideDismiss': { useOutsideDismiss: () => {} },
          './ContextUsageIcon.vue': compileUsageIcon(platform, theme),
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            usage: usage.value,
            compacting: compacting.value,
            canCompact: false,
          }),
      })

      app.mount(root)

      try {
        assert.ok(find(root, platform === 'h5' ? 'svg' : 'image'))

        assert.equal(progressRing(root, platform), undefined)

        for (const usedTokens of [0, 25, 50, 99, 100, 200, -5, NaN]) {
          usage.value = { usedTokens, contextWindow: 100 } as RemoteContextUsage

          await nextTick()
          const progress = progressRing(root, platform)

          if (usedTokens <= 0 || Number.isNaN(usedTokens)) {
            assert.equal(progress, undefined)

            continue
          }

          assert.ok(progress)

          assert.equal(progress.props.fill, 'none')

          assert.equal(progress.props['stroke-linecap'], 'round')

          assert.equal(progress.props.transform, 'rotate(-90 8 8)')

          assert.ok(
            Math.abs(
              Number(progress.props['stroke-dashoffset']) -
                2 * Math.PI * 5.5 * (1 - Math.min(usedTokens, 100) / 100),
            ) < 0.00001,
          )
        }

        usage.value = { usedTokens: 10, contextWindow: 0 } as RemoteContextUsage

        await nextTick()

        assert.equal(progressRing(root, platform), undefined)

        usage.value = {
          usedTokens: 10,
          contextWindow: 100,
        } as RemoteContextUsage

        await nextTick()
        const darkStroke = progressRing(root, platform)!.props.stroke

        theme.value = 'light'

        await nextTick()

        assert.notEqual(progressRing(root, platform)!.props.stroke, darkStroke)

        usage.value = { usedTokens: 100, contextWindow: 100, updatedAt: 5 }

        compacting.value = true

        await nextTick()

        const spinning = find(root, (item) =>
          String(item.props.class).includes('spinning'),
        )
        const arc = progressRing(root, platform)!.props

        assert.ok(spinning)

        assert.equal(arc.stroke, themeValue('light', '--control-accent'))

        assert.equal(
          Number(arc['stroke-dashoffset']),
          Number(arc['stroke-dasharray']) * 0.75,
        )

        assert.equal(
          find(root, 'button')!.props['aria-label'],
          '正在压缩上下文…',
        )

        usage.value = { usedTokens: 50, contextWindow: 100, updatedAt: 6 }

        compacting.value = false

        await nextTick()

        const updated = progressRing(root, platform)!.props

        assert.equal(
          Number(updated['stroke-dashoffset']),
          Number(updated['stroke-dasharray']) / 2,
        )

        assert.equal(
          find(root, (item) =>
            String(item.props.class).includes('context-cap'),
          ),
          undefined,
        )
      } finally {
        app.unmount()
      }
    },
  )
}
