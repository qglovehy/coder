import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { h, nextTick, ref, type Slots } from 'vue'
import { compileStyle, parse } from '@vue/compiler-sfc'
import type { CliProvider } from '../src/services/cliProfiles'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

const api = 'api-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as const
const providers: CliProvider[] = ['codex', 'codex2', 'codex3', api]
const model = {
  id: 'gpt-6.1-sol',
  name: 'GPT-6.1 Sol',
  isDefault: true,
  efforts: ['medium'],
  defaultEffort: 'medium',
}
const connection = {
  id: api,
  name: 'Codex0.25',
  type: 'codex',
  baseUrl: 'https://example.com',
  model: model.id,
  keyConfigured: true,
}

test('通用 Codex 资源无账号角标，独立账号 1/2/3 均保留数字角标', () => {
  const base = readFileSync(
    new URL('../src/static/icons/codex.svg', import.meta.url),
    'utf8',
  )

  assert.doesNotMatch(base, new RegExp('<text\\b|<circle\\b'))

  for (const digit of [1, 2, 3]) {
    const svg = readFileSync(
      new URL('../src/static/icons/codex' + digit + '.svg', import.meta.url),
      'utf8',
    )

    assert.ok(svg.includes('>' + digit + '</text>'))
  }
})

for (const platform of ['h5', 'app'] as const) {
  for (const view of ['menu', 'models'] as const) {
    test(
      platform + ' ' + view + ' Codex API 使用通用图标，内置账号使用独立角标',
      async () => {
        const component = compileComponent(
          new URL(
            view === 'menu'
              ? '../src/pages/workspace/components/connection/CliSwitcher.vue'
              : '../src/components/ModelControls.vue',
            import.meta.url,
          ),
          {
            '@/components/MotionPresence.vue': {
              props: ['visible'],
              setup:
                (props: { visible: boolean }, { slots }: { slots: Slots }) =>
                () =>
                  props.visible ? h('view', slots.default?.()) : null,
            },
            '@/composables/usePopoverPosition': {
              usePopoverPosition: () => ({ anchorId: 'test', style: ref({}) }),
            },
            '@/composables/useOutsideDismiss': { useOutsideDismiss: () => {} },
            '@/composables/useTheme': { useTheme: () => ref('dark') },
          },
          {},
          platform,
        )
        const root = node('root')
        const app = renderer().createApp({
          render: () =>
            h(component, {
              provider: 'codex',
              providers,
              connections: [connection],
              disabled: false,
              ...(view === 'models'
                ? {
                    models: [model],
                    model: model.id,
                    effort: 'medium',
                    fast: false,
                    catalog: providers.slice(1).map((provider) => ({
                      provider,
                      models: [model],
                    })),
                  }
                : {}),
            }),
        })

        app.mount(root)

        try {
          const trigger = find(root, 'button')!

          ;(trigger.props.onClick as () => void)()

          await nextTick()

          for (const icon of ['codex', 'codex1', 'codex2', 'codex3']) {
            const src =
              '/static/icons/' + icon + (platform === 'h5' ? '.svg' : '.png')

            assert.ok(
              find(root, (element) => element.props.src === src),
              src,
            )

            const image = find(root, (element) => element.props.src === src)!

            assert.equal(
              String(image.props.class).includes('app-icon--account'),
              icon !== 'codex',
            )
          }

          const apiOption = find(
            root,
            (element) =>
              element.type === 'button' &&
              element.children.some((child) => child.text === connection.name),
          )!

          assert.ok(apiOption)

          assert.equal(
            find(apiOption, 'image')!.props.src,
            '/static/icons/codex.' + (platform === 'h5' ? 'svg' : 'png'),
          )

          assert.equal(
            find(root, (element) => element.text === 'Codex2'),
            undefined,
          )

          assert.equal(
            find(root, (element) => element.text === 'Codex3'),
            undefined,
          )
        } finally {
          app.unmount()
        }
      },
    )
  }
}

test('账号角标保留彩色和白色数字，不受亮色主题的通用变暗滤镜影响', () => {
  const file = new URL('../src/components/AppIcon.vue', import.meta.url)
  const { descriptor } = parse(readFileSync(file, 'utf8'))
  const style = compileStyle({
    source: descriptor.styles[0].content,
    filename: file.pathname,
    id: 'account-icon-theme-test',
  })

  assert.deepEqual(style.errors, [])
  const filters = new Map<string, string>()

  style.rawResult!.root.walkRules((rule) => {
    rule.walkDecls('filter', (declaration) => {
      filters.set(rule.selector, declaration.value)
    })
  })

  assert.equal(filters.get('.app-icon'), 'var(--icon-filter)')

  assert.equal(filters.get('.app-icon--account'), 'none')

  assert.equal(
    filters.get('.app-icon--monochrome'),
    'var(--icon-monochrome-filter)',
  )
})
