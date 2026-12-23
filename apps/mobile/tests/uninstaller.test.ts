import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia } from 'pinia'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import ts from 'typescript'
import { effectScope, h, nextTick, ref } from 'vue'
import { compileStyle, parse } from '@vue/compiler-sfc'
import { useUninstaller } from '../src/composables/useUninstaller'
import palette from '../src/styles/theme-palette.json'
import { transport } from '../src/services/transport'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

test('Docker 卸载页确认后显示回执，状态中断可关闭，宿主机失败可重试', async () => {
  const visible = ref(true)
  const requests: string[] = []
  let confirm = false
  let status = 'idle'
  let poll: (() => Promise<void>) | undefined
  const path = new URL(
    '../src/pages/workspace/components/settings/DockerUninstallDialog.vue',
    import.meta.url,
  )
  const { descriptor } = parse(readFileSync(path, 'utf8'))

  assert.match(
    descriptor.styles[0].content,
    new RegExp(
      '\\.docker-uninstall-option\\s*\\{[^}]*justify-content: flex-start',
    ),
  )
  const component = compileComponent(
    path,
    {
      '@/components/AppIcon.vue': { render: () => null },
      '@/services/dialog': { showDialog: async () => ({ confirm }) },
      '@/store/preferences': {
        usePreferencesStore: () => ({
          agentUrl: 'wss://docker.test/agent',
          agentToken: 'test-token',
        }),
      },
      '@/components/AppFormDialog.vue': {
        props: ['visible'],
        setup:
          (_props: unknown, { slots }: import('vue').SetupContext) =>
          () =>
            h('view', [
              h('view', slots.default?.()),
              h('view', slots.footer?.()),
            ]),
      },
    },
    {
      URL,
      AbortController,
      setInterval: (callback: () => Promise<void>) => {
        poll = callback
      },
      clearInterval: () => {
        poll = undefined
      },
      window: { location: { host: 'docker.test', protocol: 'https:' } },
      fetch: async (url: string, options: RequestInit) => {
        assert.equal(url, '/container/uninstall')

        assert.equal(
          (options.headers as Record<string, string>).Authorization,
          'Bearer test-token',
        )

        if (options.method === 'POST') {
          requests.push(String(options.body))
        } else if (status === 'offline') {
          throw new Error('fetch failed')
        }

        return {
          ok: true,
          json: async () => ({
            status: options.method === 'POST' ? 'accepted' : status,
          }),
        }
      },
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        visible: visible.value,
        onClose: () => (visible.value = false),
      }),
  })

  app.use(createPinia())

  app.mount(root)

  /** 点击指定的卷选项或卸载按钮。
   * @param label 当前控件的可访问名称或显示文字。
   */
  async function click(label: string) {
    const control = find(
      root,
      (item) =>
        item.type === 'button' &&
        (item.props['aria-label'] === label ||
          item.text.trim() === label ||
          item.children.some((child) => child.text.trim() === label)),
    )

    assert.ok(control, label)

    assert.notEqual(control.props.disabled, true)

    const activate = control.props.onClick as () => Promise<void> | void

    await activate()

    await nextTick()
  }

  try {
    await new Promise((resolve) => setImmediate(resolve))

    await click('配置卷')

    await click('程序卷')

    await click('卸载 CodeR')

    assert.deepEqual(requests, [])

    confirm = true

    await Promise.all([click('卸载 CodeR'), click('卸载 CodeR')])

    assert.deepEqual(requests, ['110'])

    assert.ok(find(root, (item) => item.text === '卸载请求已接收'))

    assert.equal(
      find(root, (item) => item.props.role === 'checkbox'),
      undefined,
    )

    status = 'offline'

    await poll!()

    await nextTick()

    assert.ok(
      find(root, (item) => item.text.includes('最终结果请查看服务器卸载日志')),
    )

    status = 'failed'

    await poll!()

    await nextTick()

    assert.ok(find(root, (item) => item.text.includes('宿主机卸载失败')))

    assert.equal(
      find(root, (item) => item.text === '卸载请求已接收'),
      undefined,
    )

    await click('卸载 CodeR')

    await click('完成')

    assert.deepEqual(requests, ['110', '110'])

    assert.equal(visible.value, false)

    assert.equal(poll, undefined)

    status = 'idle'

    visible.value = true

    await nextTick()

    await new Promise((resolve) => setImmediate(resolve))

    await click('项目卷')

    await click('卸载 CodeR')

    assert.deepEqual(requests, ['110', '110', '001'])
  } finally {
    app.unmount()
  }
})

test('卸载入口合并点击，准备成功后进入卸载页，失败保留当前页并允许重试', async (context) => {
  let calls = 0
  let finish!: (result: { url: string }) => void
  const destinations: string[] = []
  const scope = effectScope()
  const form = scope.run(() =>
    useUninstaller({
      connected: () => true,
      visible: () => true,
      available: () => true,
      request: async () => {
        calls++

        if (calls === 1) {
          throw new Error('卸载页面准备失败')
        }

        return new Promise((resolve) => {
          finish = resolve
        })
      },
      navigate: (url) => destinations.push(url),
    }),
  )!

  context.after(() => scope.stop())

  await form.open()

  assert.match(form.error.value, new RegExp('准备失败'))

  assert.deepEqual(destinations, [])

  assert.equal(form.busy.value, false)
  const pending = form.open()

  await form.open()

  assert.equal(form.busy.value, true)

  assert.equal(calls, 2)

  assert.equal(form.error.value, '')

  finish({ url: 'fixture-uninstaller' })

  await pending

  assert.deepEqual(destinations, ['fixture-uninstaller'])

  assert.equal(form.busy.value, false)
})

test('断线、关闭设置、非本机网页和卸载组件后均不发起无效请求或迟到跳转', async () => {
  for (const condition of ['disconnected', 'hidden', 'remote', 'disposed']) {
    let connected = true
    let visible = true
    let available = true
    let calls = 0
    let navigations = 0
    let finish!: (result: { url: string }) => void
    const scope = effectScope()
    const form = scope.run(() =>
      useUninstaller({
        connected: () => connected,
        visible: () => visible,
        available: () => available,
        request: async () => {
          calls++

          return new Promise((resolve) => {
            finish = resolve
          })
        },
        navigate: () => navigations++,
      }),
    )!
    const pending = form.open()

    connected = condition !== 'disconnected'

    visible = condition !== 'hidden'

    available = condition !== 'remote'

    if (condition === 'disposed') {
      scope.stop()
    }

    finish({ url: 'fixture-uninstaller' })

    await pending

    assert.equal(navigations, 0)

    await form.open()

    assert.equal(calls, 1)

    scope.stop()
  }
})

test('关闭后重新打开设置或连接重建时，旧请求不再触发跳转', async () => {
  for (const changed of ['visible', 'connected'] as const) {
    const state = { visible: ref(true), connected: ref(true) }
    let finish!: (result: { url: string }) => void
    let navigations = 0
    const scope = effectScope()
    const form = scope.run(() =>
      useUninstaller({
        visible: () => state.visible.value,
        connected: () => state.connected.value,
        available: () => true,
        request: () =>
          new Promise((resolve) => {
            finish = resolve
          }),
        navigate: () => navigations++,
      }),
    )!
    const pending = form.open()

    state[changed].value = false

    state[changed].value = true

    finish({ url: 'obsolete' })

    await pending

    assert.equal(navigations, 0)

    assert.equal(form.busy.value, false)

    scope.stop()
  }
})

test('配置页先请求卸载提醒，确认后打开对应部署的卸载入口', async (context) => {
  const requests: string[] = []
  const destinations: string[] = []
  const url = 'http://127.0.0.1:45678/#' + 'a'.repeat(64)
  let dockerAvailable = false
  const visible = ref(true)
  const panel = ref<{ openUninstall: () => Promise<void> | undefined }>()
  let reminders = 0
  let dockerOpens = 0

  context.mock.method(transport, 'request', async (action: string) => {
    requests.push(action)

    return action === 'device.openUninstaller'
      ? { url }
      : { configured: false, defaultRecipient: '', dockerAvailable }
  })
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/settings/UserSettingsPanel.vue',
      import.meta.url,
    ),
    {
      '@/components/AppIcon.vue': { render: () => null },
      '@/store/appLock': { useAppLockStore: () => ({ native: false }) },
      './ServerProjectDirectoryCard.vue': { render: () => null },
      './DockerBackupCard.vue': { render: () => null },
      './DesktopPetSettings.vue': { render: () => null },
      './PromptSettingsSection.vue': { render: () => null },
      '@/composables/useTheme': {
        useTheme: () => ({
          mode: ref('dark'),
          name: ref('dark'),
          color: ref('default'),
          setMode: () => {},
          setColor: () => {},
        }),
      },
      '@/services/uninstaller': {
        canOpenUninstaller: () => true,
        navigateToUninstaller: (target: string) => destinations.push(target),
        prepareUninstallerNavigation: () => ({
          navigate: (target: string) => destinations.push(target),
          close: () => {},
        }),
      },
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        ref: panel,
        settings: {
          customInstructions: '',
          emailEnabled: false,
          emailAddress: '',
        },
        visible: visible.value,
        connected: true,
        onRequestUninstall: () => reminders++,
        onOpenDockerUninstall: () => dockerOpens++,
        screenshot: {
          supported: ref(false),
          enabled: ref(false),
          requesting: ref(false),
          error: ref(''),
          suggestion: ref(null),
          toggle: () => {},
          add: () => {},
          dismiss: () => {},
        },
      }),
  })

  app.use(createPinia())

  app.mount(root)

  try {
    const computer = find(
      root,
      (item) => item.type === 'button' && item.props['aria-label'] === '配置',
    )!
    const select = computer.props.onClick as () => void

    select()

    await nextTick()
    const button = find(
      root,
      (item) => item.props['aria-label'] === '卸载 CodeR',
    )!
    const click = button.props.onClick as () => Promise<void>

    await click()

    assert.equal(reminders, 1)

    assert.deepEqual(destinations, [])

    await panel.value!.openUninstall()

    assert.equal(
      requests.filter((action) => action === 'device.openUninstaller').length,
      1,
    )

    assert.deepEqual(destinations, [url])

    visible.value = false

    await nextTick()

    dockerAvailable = true

    visible.value = true

    await nextTick()

    await click()

    assert.equal(reminders, 2)

    assert.equal(dockerOpens, 0)

    await panel.value!.openUninstall()

    assert.equal(dockerOpens, 1)

    assert.equal(
      requests.filter((action) => action === 'device.openUninstaller').length,
      1,
    )
  } finally {
    app.unmount()
  }
})

/** 对实际跳转服务进行平台预处理，不依赖浏览器或原生全局对象。
 * @param platform H5 或原生 App。
 * @param hostname 当前浏览器页面的主机。
 * @param blocked 是否模拟浏览器拦截新标签页。
 * @param userAgent 浏览器或桌面窗口的标识。
 */
function platformService(
  platform: 'h5' | 'app',
  hostname: string,
  blocked = false,
  userAgent = '',
) {
  const file = new URL('../src/services/uninstaller.ts', import.meta.url)
  const require = createRequire(file)
  const {
    initPreContext,
    preJs,
  } = require('@dcloudio/uni-cli-shared/dist/preprocess')

  initPreContext(platform)
  const source = ts.transpileModule(preJs(readFileSync(file, 'utf8')), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  const module = {
    exports: {} as {
      canOpenUninstaller: (serverMode?: boolean) => boolean
      navigateToUninstaller: (url: unknown) => void
      prepareUninstallerNavigation: (serverMode?: boolean) => {
        navigate: (url: string) => void
        close: () => void
      }
    },
  }
  const destinations: string[] = []
  const popupDestinations: string[] = []
  const opened: string[] = []
  const popup = {
    closed: false,
    opener: {} as unknown,
    location: { replace: (url: string) => popupDestinations.push(url) },
    close: () => {
      popup.closed = true
    },
  }

  new Script(source).runInNewContext({
    module,
    exports: module.exports,
    URL,
    window: {
      navigator: { userAgent },
      location: {
        hostname,
        href: 'http://' + hostname + ':9006/',
        replace: (url: string) => destinations.push(url),
      },
      open: (url: string) => {
        opened.push(url)

        return blocked ? null : popup
      },
    },
  })

  return { ...module.exports, destinations, popupDestinations, opened, popup }
}

test('卸载使用预先打开的独立标签页，禁用 opener；拦截弹窗时替换当前页', () => {
  const address = 'http://127.0.0.1:45678/#' + 'a'.repeat(64)

  for (const blocked of [false, true]) {
    const service = platformService('h5', 'localhost', blocked)
    const navigation = service.prepareUninstallerNavigation()

    assert.deepEqual(service.opened, ['about:blank'])

    if (!blocked) {
      assert.equal(service.popup.opener, null)
    }

    navigation.navigate(address)

    assert.deepEqual(service.destinations, blocked ? [address] : [])

    assert.deepEqual(service.popupDestinations, blocked ? [] : [address])

    navigation.close()

    assert.equal(service.popup.closed, !blocked)
  }

  const service = platformService('h5', 'localhost')
  const navigation = service.prepareUninstallerNavigation()

  service.popup.closed = true

  assert.throws(
    () => navigation.navigate(address),
    new RegExp('卸载页面已关闭'),
  )

  assert.deepEqual(service.popupDestinations, [])
})

test('桌面窗口在当前页打开卸载器，不创建空白窗口', () => {
  const service = platformService('h5', 'localhost', false, 'CodeRDesktop/1')
  const address = 'http://127.0.0.1:45678/#' + 'a'.repeat(64)

  service.prepareUninstallerNavigation().navigate(address)

  assert.deepEqual(service.opened, [])

  assert.deepEqual(service.destinations, [address])
})

test('卸载请求前同步创建标签页，准备失败或请求失效时关闭，成功导航后保留', async () => {
  for (const scenario of [
    'completed',
    'failed',
    'stale',
    'navigation-failed',
  ]) {
    const events: string[] = []
    let finish!: (result: { url: string }) => void
    let visible = true
    const scope = effectScope()
    const form = scope.run(() =>
      useUninstaller({
        connected: () => true,
        visible: () => visible,
        available: () => true,
        prepareNavigation: () => {
          events.push('prepare')

          return {
            navigate: () => {
              events.push('navigate')

              if (scenario === 'navigation-failed') {
                throw new Error('fixture closed tab')
              }
            },
            close: () => events.push('close'),
          }
        },
        request: async () => {
          events.push('request')

          if (scenario === 'failed') {
            throw new Error('fixture preparation failed')
          }

          return new Promise((resolve) => {
            finish = resolve
          })
        },
        navigate: () => {
          throw new Error('must use reserved tab')
        },
      }),
    )!

    try {
      const pending = form.open()

      assert.deepEqual(events, ['prepare', 'request'])

      await form.open()

      visible = scenario !== 'stale'

      if (scenario !== 'failed') {
        finish({ url: 'fixture' })
      }

      await pending

      assert.equal(events.filter((event) => event === 'prepare').length, 1)

      assert.equal(
        events.includes('navigate'),
        ['completed', 'navigation-failed'].includes(scenario),
      )

      assert.equal(events.includes('close'), scenario !== 'completed')

      assert.equal(form.busy.value, false)
    } finally {
      scope.stop()
    }
  }
})

test('只在本机 H5 提供卸载入口，跳转严格限制为独立卸载器地址', () => {
  const address = 'http://127.0.0.1:45678/#' + 'a'.repeat(64)

  for (const host of ['localhost', '127.0.0.1', '127.0.0.2', '[::1]']) {
    const service = platformService('h5', host)

    assert.equal(service.canOpenUninstaller(), true)

    service.navigateToUninstaller(address)

    assert.deepEqual(service.destinations, [address])

    for (const invalid of [
      undefined,
      'https://example.com/#' + 'a'.repeat(64),
      'http://127.0.0.1:45678/arbitrary',
      'http://127.0.0.1:45678/?command=delete#' + 'a'.repeat(64),
      'http://user@127.0.0.1:45678/#' + 'a'.repeat(64),
      'http://127.0.0.1:45678/#invalid',
    ]) {
      assert.throws(() => service.navigateToUninstaller(invalid))
    }

    assert.equal(service.destinations.length, 1)
  }

  for (const [platform, host] of [
    ['h5', '192.168.1.100'],
    ['h5', 'localhost.example.com'],
    ['app', '127.0.0.1'],
  ] as const) {
    const service = platformService(platform, host)

    assert.equal(service.canOpenUninstaller(), false)

    assert.throws(() => service.navigateToUninstaller(address))

    assert.deepEqual(service.destinations, [])
  }
})

test('卸载按钮沿用配置按钮尺寸，发送打开事件，准备中与断线时禁用，非本机隐藏', async () => {
  const file = new URL(
    '../src/pages/workspace/components/settings/ComputerConfigurationCard.vue',
    import.meta.url,
  )
  const component = compileComponent(file, {
    '@/components/AppIcon.vue': { render: () => null },
  })
  const props = ref({
    directory: 'D:/Private/CodeR',
    file: '',
    connected: true,
    loading: false,
    opening: false,
    error: '',
    uninstallAvailable: true,
    uninstalling: false,
  })
  let clicked = 0
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        ...props.value,
        onUninstall: () => clicked++,
      }),
  })

  app.use(createPinia())

  app.mount(root)

  try {
    const button = find(
      root,
      (item) => item.props['aria-label'] === '卸载 CodeR',
    )!

    assert.match(String(button.props.class), new RegExp('configuration-open'))

    assert.equal(button.props.disabled, false)
    const click = button.props.onClick as () => void

    click()

    assert.equal(clicked, 1)

    props.value.uninstalling = true

    await nextTick()

    assert.equal(button.props.disabled, true)

    assert.equal(button.props['aria-busy'], true)

    props.value.uninstalling = false

    props.value.connected = false

    await nextTick()

    assert.equal(button.props.disabled, true)

    props.value.uninstallAvailable = false

    await nextTick()

    assert.equal(
      find(root, (item) => item.props['aria-label'] === '卸载 CodeR'),
      undefined,
    )
  } finally {
    app.unmount()
  }
  const { descriptor } = parse(readFileSync(file, 'utf8'))
  const style = compileStyle({
    filename: file.pathname,
    source: descriptor.styles[0].content,
    id: 'uninstaller-theme-test',
    preprocessLang: 'scss',
  })

  assert.deepEqual(style.errors, [])
  let background = ''

  style.rawResult!.root.walkRules('.configuration-uninstall', (rule) => {
    rule.walkDecls('background', (declaration) => {
      background = declaration.value
    })
  })

  assert.equal(background, 'var(--danger-action-background)')

  for (const name of ['dark', 'light'] as const) {
    const color = palette[name]['--danger-action-background']

    assert.match(color, new RegExp('^#[a-f\\d]{8}$'))

    assert.ok(parseInt(color.slice(1, 3), 16) > parseInt(color.slice(3, 5), 16))

    assert.ok(
      parseInt(color.slice(7), 16) > 0 && parseInt(color.slice(7), 16) < 255,
    )
  }
})

test('服务器卸载只接受固定同源路径，拒绝外站和路径注入', () => {
  const service = platformService('h5', '192.168.1.100')
  const path = '/__coder/uninstall/#' + 'a'.repeat(64)

  assert.equal(service.canOpenUninstaller(true), true)

  service.navigateToUninstaller(path)

  assert.deepEqual(service.destinations, ['http://192.168.1.100:9006' + path])

  for (const invalid of [
    '//evil.example' + path,
    'http://evil.example' + path,
    path + '?delete=1',
    '/__coder/uninstall/../#' + 'a'.repeat(64),
  ]) {
    assert.throws(() => service.navigateToUninstaller(invalid))
  }
})
