import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { h, nextTick, ref } from 'vue'
import { compileStyle, parse } from '@vue/compiler-sfc'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'
import type { CliProvider } from '../src/services/cliProfiles'

test('手机侧栏展开后不建立固定定位包含块，CLI 菜单及关闭遮罩以视口定位', () => {
  const source = readFileSync(
    new URL('../src/styles/codex.scss', import.meta.url),
    'utf8',
  )
  const drawer = source.match(
    new RegExp('\\.compact \\.workspace-sidebar\\s*\\{([^}]+)\\}'),
  )![1]

  assert.doesNotMatch(
    drawer,
    new RegExp('(?:transform|filter|perspective|contain|will-change)\\s*:'),
    '侧栏不能改变 fixed 定位参照，否则 CLI 菜单及遮罩会被 overflow 裁切',
  )

  assert.match(drawer, new RegExp('position:\\s*fixed\\s*;'))

  assert.doesNotMatch(
    drawer,
    new RegExp('visibility:\\s*hidden'),
    '显示状态由页面直接控制',
  )
})

/** 点击内存渲染器中的真实模板按钮。
 * @param element 已查找到的可交互节点。
 */
async function click(element: HostNode) {
  const handler = element.props.onClick as () => void

  handler()

  await nextTick()
}

for (const platform of ['h5', 'app'] as const) {
  test(
    platform + ' Codex2、Codex3 使用独立账号图标并支持分别登录与切换',
    async () => {
      const provider = ref<CliProvider>('codex')
      const authentication = ref({ codex: 'authenticated', codex2: 'required' })
      const login: CliProvider[] = []
      const selected: CliProvider[] = []
      const logout: CliProvider[] = []
      let preferredHeight = 0
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/connection/CliSwitcher.vue',
          import.meta.url,
        ),
        {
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
            usePopoverPosition: (
              _visible: unknown,
              _width: number,
              _placement: string,
              height: number,
            ) => {
              preferredHeight = height

              return {
                anchorId: 'codex2-test',
                style: ref({ zIndex: '50', maxHeight: height + 'px' }),
              }
            },
          },
          '@/composables/useOutsideDismiss': { useOutsideDismiss: () => {} },
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            provider: provider.value,
            providers: ['codex', 'codex2', 'codex3'],
            disabled: false,
            authentication: authentication.value,
            logoutProviders: ['codex', 'codex2', 'codex3'],
            onLogin: (value: CliProvider) => login.push(value),
            onSelect: (value: CliProvider) => {
              selected.push(value)

              provider.value = value
            },
            onLogout: (value: CliProvider) => logout.push(value),
          }),
      })

      app.mount(root)

      /** 打开菜单并返回第二账号的真实操作按钮。 */
      async function secondaryButton() {
        if (!find(root, (element) => element.props.role === 'menu')) {
          await click(
            find(root, (element) => element.props['aria-haspopup'] === 'menu')!,
          )
        }

        return find(
          root,
          (element) =>
            element.props.role === 'menuitemradio' &&
            element.children.some((child) => child.text === 'Codex') &&
            Boolean(
              find(
                element,
                (child) =>
                  child.type === 'image' &&
                  child.props.src ===
                    '/static/icons/codex2.' +
                      (platform === 'h5' ? 'svg' : 'png'),
              ),
            ),
        )!
      }

      try {
        const button = await secondaryButton()
        const menu = find(root, (element) => element.props.role === 'menu')!
        const style = menu.props.style as Record<string, string>

        assert.equal(preferredHeight, 520)

        assert.equal(style.maxHeight, '520px')

        assert.equal(style.zIndex, '90')

        const third = find(
          root,
          (element) =>
            element.props.role === 'menuitemradio' &&
            element.children.some((child) => child.text === 'Codex') &&
            Boolean(
              find(
                element,
                (child) =>
                  child.type === 'image' &&
                  child.props.src ===
                    '/static/icons/codex3.' +
                      (platform === 'h5' ? 'svg' : 'png'),
              ),
            ),
        )!

        assert.ok(button)

        assert.equal(
          find(root, (element) => element.props.class === 'cli-account-number'),
          undefined,
          '账号通过角标图标区分，不显示额外账号文字',
        )

        assert.ok(
          find(
            third,
            (element) =>
              element.type === 'image' &&
              element.props.src ===
                '/static/icons/codex3.' + (platform === 'h5' ? 'svg' : 'png'),
          ),
        )

        assert.ok(
          find(
            button,
            (element) =>
              element.type === 'image' &&
              element.props.src ===
                '/static/icons/codex2.' + (platform === 'h5' ? 'svg' : 'png'),
          ),
        )

        await click(button)

        assert.deepEqual(login, ['codex2'])

        assert.deepEqual(selected, [])

        authentication.value.codex2 = 'authenticated'

        await nextTick()

        await click(await secondaryButton())

        assert.deepEqual(selected, ['codex2'])

        assert.ok(
          find(
            find(root, (element) => element.props['aria-haspopup'] === 'menu')!,
            (element) =>
              element.type === 'image' &&
              element.props.src ===
                '/static/icons/codex2.' + (platform === 'h5' ? 'svg' : 'png'),
          ),
          '选中账号后顶部入口恢复同一账号的角标图标',
        )

        assert.equal(
          find(root, (element) => element.props['aria-haspopup'] === 'menu')!
            .props['aria-label'],
          '切换 CLI，当前 Codex2',
        )

        await secondaryButton()

        await click(
          find(
            root,
            (element) => element.props['aria-label'] === '退出 Codex2 登录',
          )!,
        )

        assert.deepEqual(logout, ['codex2'])

        assert.equal(authentication.value.codex, 'authenticated')
      } finally {
        app.unmount()
      }
    },
  )

  test(
    platform +
      ' 入口显示选中 CLI 或自定义接入名称，保留分组、固定底部和切换行为',
    async () => {
      const provider = ref<CliProvider>('codex')
      const disabled = ref(false)
      const selections: CliProvider[] = []
      let configured = 0
      let localConfigured = 0
      const api = 'api-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as const
      const providers = ref<CliProvider[]>([
        api,
        'codex',
        'codex2',
        'grok',
        'deepseek',
        'deepseek',
      ])
      const canConfigure = ref(true)
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/connection/CliSwitcher.vue',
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
            usePopoverPosition: () => ({
              anchorId: 'cli-anchor',
              style: ref({ maxHeight: '180px', overflowY: 'auto' }),
            }),
          },
          '@/composables/useOutsideDismiss': { useOutsideDismiss: () => {} },
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            provider: provider.value,
            providers: providers.value,
            connections: providers.value.includes(api)
              ? [
                  {
                    id: api,
                    name: '我的 Opus',
                    type: 'codex2',
                    baseUrl: 'https://example.com',
                    model: 'codex2-test',
                    keyConfigured: true,
                  },
                ]
              : [],
            canConfigure: canConfigure.value,
            onConfigure: () => {
              configured++
            },
            onConfigureLocal: () => {
              localConfigured++
            },
            disabled: disabled.value,
            onSelect: (value: CliProvider) => {
              selections.push(value)

              provider.value = value
            },
          }),
      })

      app.mount(root)

      try {
        const brand = find(
          root,
          (element) => element.props.class === 'cli-brand',
        )!

        assert.equal(brand.text, 'Codex')

        Object.assign(brand, { scrollWidth: 180, clientWidth: 120 })

        ;(
          brand.props.onMouseenter as (event: {
            currentTarget: typeof brand
          }) => void
        )({ currentTarget: brand })

        await nextTick()

        assert.ok(
          String(brand.props.class).includes('scrolling'),
          '悬浮超长名称时启动左右滚动',
        )

        await click(
          find(root, (element) => element.props['aria-haspopup'] === 'menu')!,
        )

        assert.equal(
          (brand.props.style as Record<string, string>)['--brand-shift'],
          '-60px',
          '滚动距离必须覆盖实际溢出宽度',
        )

        ;(brand.props.onMouseleave as () => void)()

        await nextTick()

        assert.equal(
          String(brand.props.class).includes('scrolling'),
          false,
          '移开鼠标后恢复静态省略显示',
        )

        Object.assign(brand, { scrollWidth: 120, clientWidth: 120 })

        ;(
          brand.props.onMouseenter as (event: {
            currentTarget: typeof brand
          }) => void
        )({ currentTarget: brand })

        await nextTick()

        assert.equal(
          String(brand.props.class).includes('scrolling'),
          false,
          '名称未溢出时不应移动',
        )

        ;(brand.props.onMouseleave as () => void)()

        if (!find(root, (element) => element.props.role === 'menu')) {
          await click(
            find(root, (element) => element.props['aria-haspopup'] === 'menu')!,
          )
        }

        const menu = find(root, (element) => element.props.role === 'menu')!
        const options = find(
          root,
          (element) => element.props.class === 'cli-options',
        )!
        const groups = options.children.filter(
          (element) => element.props.role === 'group',
        )
        const separator = find(
          options,
          (element) => element.props.role === 'separator',
        )!
        const localButton = menu.children.at(-2)!
        const configureButton = menu.children.at(-1)!

        assert.deepEqual(
          groups.map((element) => element.props['aria-label']),
          ['内置登录', '自定义接入'],
        )

        assert.ok(separator, '内置登录与自定义接入之间应显示分割线')

        assert.ok(
          options.children.indexOf(groups[0]) <
            options.children.indexOf(separator),
        )

        assert.ok(
          options.children.indexOf(separator) <
            options.children.indexOf(groups[1]),
        )

        assert.deepEqual(
          groups
            .flatMap((group) =>
              group.children
                .flatMap((row) => row.children)
                .filter((element) => element.props.role === 'menuitemradio'),
            )
            .map(
              (element) =>
                element.children.find((child) => child.type === 'text')?.text,
            ),
          ['Codex', 'Codex', 'Grok', 'Deep Code', '我的 Opus'],
        )

        assert.equal(options.parent, menu)

        assert.equal(configureButton.parent, menu, '接入按钮必须在滚动列表外')

        assert.equal(
          configureButton.children.find((child) => child.type === 'text')?.text,
          'API接入管理',
        )

        assert.equal(
          localButton.children.find((child) => child.type === 'text')?.text,
          '本地模型管理',
        )

        assert.equal(
          localButton.parent,
          menu,
          '本地管理入口同样固定在滚动列表外',
        )

        assert.equal(
          (menu.props.style as Record<string, string>).overflowY,
          'hidden',
          '弹层定位样式不能让整个菜单滚动',
        )

        await click(
          find(root, (element) => element.props.class === 'cli-dismiss')!,
        )

        assert.equal(
          find(root, (element) => element.props.role === 'menu'),
          undefined,
        )

        assert.deepEqual(selections, [])

        await click(
          find(root, (element) => element.props['aria-haspopup'] === 'menu')!,
        )
        const deepseek = find(
          root,
          (element) =>
            element.props.role === 'menuitemradio' &&
            element.children.some((child) => child.text === 'Deep Code'),
        )!

        assert.ok(deepseek)

        await click(deepseek)

        assert.deepEqual(selections, ['deepseek'])

        assert.equal(
          find(root, (element) => element.props.class === 'cli-brand')!.text,
          'Deep Code',
        )

        assert.equal(
          find(root, (element) => element.props['aria-haspopup'] === 'menu')!
            .props['aria-label'],
          '切换 CLI，当前 Deep Code',
        )

        await click(
          find(root, (element) => element.props['aria-haspopup'] === 'menu')!,
        )

        assert.equal(
          find(
            root,
            (element) =>
              element.props.role === 'menuitemradio' &&
              element.props['aria-checked'] === true,
          )!.children.find((child) => child.type === 'text')?.text,
          'Deep Code',
        )

        await click(
          find(
            root,
            (element) =>
              element.props.role === 'menuitemradio' &&
              element.props['aria-checked'] === true,
          )!,
        )

        assert.deepEqual(selections, ['deepseek'])

        await click(
          find(root, (element) => element.props['aria-haspopup'] === 'menu')!,
        )

        await click(
          find(
            root,
            (element) =>
              element.props.role === 'menuitem' &&
              element.children.some((child) => child.text === '本地模型管理'),
          )!,
        )

        assert.equal(localConfigured, 1)

        assert.equal(configured, 0)

        await click(
          find(root, (element) => element.props['aria-haspopup'] === 'menu')!,
        )

        await click(
          find(
            root,
            (element) =>
              element.props.role === 'menuitem' &&
              element.children.some((child) => child.text === 'API接入管理'),
          )!,
        )

        assert.equal(configured, 1)

        assert.equal(localConfigured, 1)

        assert.deepEqual(selections, ['deepseek'])

        providers.value = ['codex', 'codex2']

        await nextTick()

        await click(
          find(root, (element) => element.props['aria-haspopup'] === 'menu')!,
        )

        assert.equal(
          find(root, (element) => element.props.role === 'separator'),
          undefined,
          '没有自定义接入时不显示多余分割线',
        )

        providers.value = [api]

        await nextTick()

        assert.equal(
          find(root, (element) => element.props.role === 'separator'),
          undefined,
          '只有自定义接入时不显示多余分割线',
        )

        assert.equal(
          find(root, (element) => element.props.role === 'group')!.props[
            'aria-label'
          ],
          '自定义接入',
        )

        await click(
          find(root, (element) => element.props.role === 'menuitemradio')!,
        )

        assert.equal(provider.value, api)

        assert.equal(
          find(root, (element) => element.props.class === 'cli-brand')!.text,
          '我的 Opus',
        )

        assert.equal(
          find(root, (element) => element.props['aria-haspopup'] === 'menu')!
            .props['aria-label'],
          '切换 CLI，当前 我的 Opus',
        )

        await click(
          find(root, (element) => element.props['aria-haspopup'] === 'menu')!,
        )

        canConfigure.value = false

        await nextTick()

        assert.equal(
          find(root, (element) => element.props.role === 'menuitem'),
          undefined,
        )

        disabled.value = true

        await nextTick()

        assert.equal(
          find(root, (element) => element.props['aria-haspopup'] === 'menu')!
            .props.disabled,
          true,
        )
      } finally {
        app.unmount()
      }
    },
  )
}

test('菜单限制高度时只滚动列表，底部 API 接入按钮保留高度', () => {
  const source = readFileSync(
    new URL(
      '../src/pages/workspace/components/connection/CliSwitcher.vue',
      import.meta.url,
    ),
    'utf8',
  )
  const menu = source.match(new RegExp('\\.cli-menu\\s*\\{([^}]+)\\}'))![1]
  const options = source.match(
    new RegExp('\\.cli-options\\s*\\{([^}]+)\\}'),
  )![1]
  const footer = source.match(
    new RegExp('\\.cli-configure\\s*\\{([^}]+)\\}'),
  )![1]

  assert.match(menu, new RegExp('display:\\s*flex'))

  assert.match(menu, new RegExp('flex-direction:\\s*column'))

  assert.match(menu, new RegExp('overflow:\\s*hidden'))

  assert.match(
    menu,
    new RegExp('max-height:\\s*min\\(520px,\\s*calc\\(100dvh - 24px\\)\\)'),
  )

  assert.match(
    menu,
    new RegExp('padding:\\s*6px 0\\s*;'),
    '菜单横向留白不能将滚动条向内挤',
  )

  assert.match(options, new RegExp('min-height:\\s*0'))

  assert.match(options, new RegExp('overflow-y:\\s*auto'))

  assert.match(footer, new RegExp('flex-shrink:\\s*0'))

  assert.match(footer, new RegExp('border-radius:\\s*var\\(--radius-8\\)'))

  assert.match(footer, new RegExp('min-height:\\s*42px'))

  assert.match(
    source,
    new RegExp(
      '\\.cli-option\\.cli-configure::before\\s*\\{[^}]*background:\\s*var\\(--neutral-33\\)',
    ),
  )

  assert.match(
    source,
    new RegExp(
      '\\.cli-option\\.cli-configure:hover\\s*\\{[^}]*background:\\s*var\\(--hover-08\\)',
    ),
  )
})

test('接入菜单及关闭遮罩高于 header 和分隔线，仍低于模态弹窗', () => {
  const workspace = readFileSync(
    new URL('../src/styles/codex.scss', import.meta.url),
    'utf8',
  )
  const source = readFileSync(
    new URL(
      '../src/pages/workspace/components/connection/CliSwitcher.vue',
      import.meta.url,
    ),
    'utf8',
  )
  const header = workspace.match(
    new RegExp('\\.workspace-header\\s*\\{([^}]+)\\}'),
  )![1]
  const dismiss = source.match(
    new RegExp('\\.cli-dismiss\\s*\\{([^}]+)\\}'),
  )![1]
  const headerLayer = Number(header.match(new RegExp('z-index:\\s*(\\d+)'))![1])
  const dismissLayer = Number(
    dismiss.match(new RegExp('z-index:\\s*(\\d+)'))![1],
  )
  const menuLayer = Number(source.match(new RegExp("zIndex:\\s*'(\\d+)'"))![1])

  assert.ok(headerLayer < dismissLayer)

  assert.ok(dismissLayer < menuLayer)

  assert.ok(menuLayer < 100)
})

test('CLI 选中与悬停背景仅由整行绘制，内部选择和退出按钮保持透明', () => {
  const file = new URL(
    '../src/pages/workspace/components/connection/CliSwitcher.vue',
    import.meta.url,
  )
  const { descriptor } = parse(readFileSync(file, 'utf8'))
  const style = compileStyle({
    source: descriptor.styles[0].content,
    filename: file.pathname,
    id: 'cli-background-test',
    preprocessLang: 'scss',
  })

  assert.deepEqual(style.errors, [])
  const backgrounds = new Map<string, string>()

  style.rawResult!.root.walkRules((rule) => {
    rule.walkDecls('background', (declaration) => {
      for (const selector of rule.selectors) {
        backgrounds.set(selector, declaration.value)
      }
    })
  })

  assert.equal(backgrounds.get('.cli-row.selected'), 'var(--hover-08)')

  assert.equal(backgrounds.get('.cli-row:hover'), 'var(--hover-08)')

  assert.equal(backgrounds.get('.cli-row .cli-option'), 'var(--transparent)')

  assert.equal(backgrounds.get('.cli-row .cli-logout'), 'var(--transparent)')

  assert.equal(backgrounds.has('.cli-option.selected'), false)

  assert.equal(backgrounds.has('.cli-logout:hover'), false)
})

test('CLI 名称不换行，溢出时在鼠标悬浮期间左右滚动', () => {
  const source = readFileSync(
    new URL(
      '../src/pages/workspace/components/connection/CliSwitcher.vue',
      import.meta.url,
    ),
    'utf8',
  )
  const brand = source.match(new RegExp('\\.cli-brand\\s*\\{([^}]+)\\}'))![1]

  assert.match(brand, new RegExp('white-space:\\s*nowrap'))

  assert.match(brand, new RegExp('overflow:\\s*hidden'))

  assert.match(brand, new RegExp('text-overflow:\\s*ellipsis'))

  assert.match(
    source,
    new RegExp(
      '@keyframes cli-brand-pan[\\s\\S]*text-indent:\\s*var\\(--brand-shift\\)',
    ),
  )

  assert.match(
    source,
    new RegExp(
      'prefers-reduced-motion:\\s*reduce[\\s\\S]*\\.cli-brand\\.scrolling\\s*\\{\\s*animation:\\s*none',
    ),
  )
})

test('切换菜单保持打开时同步运行标识，关闭和卸载后停止刷新', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const provider = ref<CliProvider>('codex')
  const busy = ref<CliProvider[]>(['codex2'])
  let running = true
  let refreshes = 0
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/connection/CliSwitcher.vue',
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
            props.visible ? h('view', slots.default?.() as []) : null,
      },
      '@/composables/usePopoverPosition': {
        usePopoverPosition: () => ({
          anchorId: 'cli-anchor',
          style: ref({}),
        }),
      },
      '@/composables/useOutsideDismiss': { useOutsideDismiss: () => {} },
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        provider: provider.value,
        providers: ['codex', 'codex2', 'grok'] as CliProvider[],
        busyProviders: busy.value,
        disabled: false,
        onRefreshActivity: () => {
          refreshes++

          busy.value = running ? ['codex2'] : []
        },
      }),
  })

  app.mount(root)

  try {
    await click(
      find(root, (element) => element.props['aria-haspopup'] === 'menu')!,
    )

    assert.equal(refreshes, 1)

    const codex2 = find(
      root,
      (element) =>
        element.props.role === 'menuitemradio' &&
        element.props['aria-label'] === 'Codex2，有会话正在执行',
    )!
    const codex = find(
      root,
      (element) =>
        element.props.role === 'menuitemradio' &&
        element.children.some((child) => child.text === 'Codex'),
    )!

    assert.ok(
      find(
        codex2,
        (element) =>
          element.type === 'icon' &&
          element.props.name === 'refresh' &&
          String(element.props.class).includes('spinning'),
      ),
      '执行中的 CLI 必须显示旋转 loading SVG',
    )

    assert.equal(codex2.props['aria-label'], 'Codex2，有会话正在执行')

    assert.equal(
      find(
        codex,
        (element) =>
          element.type === 'icon' && element.props.name === 'refresh',
      ),
      undefined,
      '空闲 CLI 不显示 loading',
    )

    assert.equal(codex.props['aria-label'], undefined)

    running = false

    context.mock.timers.tick(5000)

    await nextTick()

    assert.equal(refreshes, 2, '菜单保持打开时自动刷新，无需重新打开')

    assert.equal(
      find(
        root,
        (element) =>
          element.type === 'icon' &&
          element.props.name === 'refresh' &&
          String(element.props.class).includes('spinning'),
      ),
      undefined,
    )

    const trigger = find(
      root,
      (element) => element.props['aria-haspopup'] === 'menu',
    )!

    await click(trigger)

    context.mock.timers.tick(10000)

    assert.equal(refreshes, 2, '关闭菜单后停止刷新')

    await click(trigger)

    assert.equal(refreshes, 3, '重新打开菜单立即刷新')
  } finally {
    app.unmount()
  }

  context.mock.timers.tick(10000)

  assert.equal(refreshes, 3, '卸载时停止刷新')
})

for (const platform of ['h5', 'app'] as const) {
  test(
    platform +
      ' 已登录内置账号提供独立退出按钮，不切换会话，执行中及退出中禁止重复操作',
    async () => {
      const api = 'api-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as const
      const states = ref<Record<string, string>>({
        codex: 'authenticated',
        codex2: 'required',
        grok: 'authenticated',
        deepseek: 'authenticated',
        deepseek: 'authenticated',
        [api]: 'authenticated',
      })
      const busy = ref<CliProvider[]>(['deepseek'])
      const loggingOut = ref<CliProvider | null>(null)
      const selections: CliProvider[] = []
      const logouts: CliProvider[] = []
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/connection/CliSwitcher.vue',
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
            usePopoverPosition: () => ({
              anchorId: 'logout-anchor',
              style: ref({}),
            }),
          },
          '@/composables/useOutsideDismiss': { useOutsideDismiss: () => {} },
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            provider: 'codex',
            providers: ['codex', 'codex2', 'grok', 'deepseek', 'deepseek', api],
            disabled: false,
            authentication: states.value,
            logoutProviders: [
              'codex',
              'codex2',
              'grok',
              'deepseek',
              'deepseek',
              api,
            ],
            busyProviders: busy.value,
            loggingOut: loggingOut.value,
            onSelect: (provider: CliProvider) => selections.push(provider),
            onLogout: (provider: CliProvider) => {
              logouts.push(provider)

              loggingOut.value = provider
            },
          }),
      })

      app.mount(root)

      try {
        await click(
          find(root, (element) => element.props['aria-haspopup'] === 'menu')!,
        )

        assert.equal(
          find(
            root,
            (element) => element.props['aria-label'] === '退出 Codex2 登录',
          ),
          undefined,
        )

        const codex = find(
          root,
          (element) => element.props['aria-label'] === '退出 Codex 登录',
        )!

        assert.ok(String(codex.parent?.props.class).includes('selected'))

        const selected = find(
          codex.parent!,
          (element) => element.props.role === 'menuitemradio',
        )!

        assert.equal(selected.props['aria-checked'], true)

        assert.equal(String(selected.props.class).includes('selected'), false)

        const grok = find(
          root,
          (element) => element.props['aria-label'] === '退出 Grok 登录',
        )!
        const deepseek = find(
          root,
          (element) => element.props['aria-label'] === '退出 Deep Code 登录',
        )!

        assert.ok(codex)

        assert.ok(
          find(
            root,
            (element) => element.props['aria-label'] === '退出 Deep Code 登录',
          ),
        )

        assert.equal(deepseek.props.disabled, true)

        await click(deepseek)

        assert.deepEqual(logouts, [])

        await click(grok)

        assert.deepEqual(logouts, ['grok'])

        assert.deepEqual(selections, [])

        assert.ok(find(root, (element) => element.props.role === 'menu'))

        assert.ok(find(grok, (element) => element.text === '退出中'))

        assert.equal(codex.props.disabled, true)

        await click(codex)

        assert.deepEqual(logouts, ['grok'])

        states.value.grok = 'required'

        loggingOut.value = null

        await nextTick()

        assert.equal(
          find(
            root,
            (element) => element.props['aria-label'] === '退出 Grok 登录',
          ),
          undefined,
        )

        assert.ok(find(root, (element) => element.text === '需登录'))

        const apiRow = find(
          root,
          (element) =>
            element.props.role === 'menuitemradio' &&
            element.children.some((child) => child.text === 'API 接入'),
        )

        assert.equal(
          apiRow?.parent?.children.some(
            (element) => element.props.class === 'cli-logout',
          ),
          false,
        )
      } finally {
        app.unmount()
      }
    },
  )
}
