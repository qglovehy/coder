import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, h, nextTick, ref, shallowRef } from 'vue'
import { useUserSettings } from '../src/composables/useUserSettings'
import { transport } from '../src/services/transport'
import type { RemoteUserSettings } from '../src/types/protocol'
import { DEFAULT_CUSTOM_INSTRUCTIONS } from '../src/services/defaultInstructions'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

test('Linux 返回的桌面能力关闭并保留服务器配置路径', async (context) => {
  context.mock.method(transport, 'request', async () => ({
    configured: false,
    desktopAvailable: false,
    configurationDirectory: '/home/coder/.coder',
    configurationFile: '/home/coder/.coder/agent.env',
  }))
  const scope = effectScope()
  const form = scope.run(() =>
    useUserSettings({
      settings: () => ({
        customInstructions: '',
        emailEnabled: false,
        emailAddress: '',
      }),
      visible: () => true,
      connected: () => true,
      save: () => {},
    }),
  )!

  context.after(() => scope.stop())

  await nextTick()

  assert.equal(form.desktopAvailable.value, false)

  assert.equal(form.configurationDirectory.value, '/home/coder/.coder')
})

test('邮件开关点击后立即保存，重开保留且不提交其他分类的提示词草稿', async (context) => {
  context.mock.method(transport, 'request', async () => ({
    configured: true,
    defaultRecipient: 'recipient@example.com',
  }))
  const settings = ref<RemoteUserSettings>({
    customInstructions: '已保存提示词',
    emailEnabled: false,
    emailAddress: 'recipient@example.com',
  })
  const visible = ref(true)
  const saved: { settings: RemoteUserSettings; automatic?: boolean }[] = []
  const scope = effectScope()
  const form = scope.run(() =>
    useUserSettings({
      settings: () => settings.value,
      visible: () => visible.value,
      connected: () => true,
      save: (value, automatic) => {
        settings.value = value

        saved.push({ settings: value, automatic })
      },
    }),
  )!

  context.after(() => scope.stop())

  await nextTick()

  form.draft.value.customInstructions = '尚未保存的提示词'

  form.toggleEmail(true)

  assert.deepEqual(saved, [
    {
      settings: {
        customInstructions: '已保存提示词',
        emailEnabled: true,
        emailAddress: 'recipient@example.com',
      },
      automatic: true,
    },
  ])

  assert.equal(form.draft.value.customInstructions, '尚未保存的提示词')

  form.draft.value.emailAddress = '尚未填完的邮箱'

  form.toggleEmail(false)

  assert.equal(saved.length, 2)

  assert.deepEqual(settings.value, {
    customInstructions: '已保存提示词',
    emailEnabled: false,
    emailAddress: 'recipient@example.com',
  })

  visible.value = false

  await nextTick()

  visible.value = true

  await nextTick()

  assert.equal(form.draft.value.emailEnabled, false)

  assert.equal(form.draft.value.emailAddress, 'recipient@example.com')
})

test('自动启用邮件仍校验邮箱和发信服务，失败不改变开关，离线可关闭', async () => {
  const saved: RemoteUserSettings[] = []
  const scope = effectScope()
  const form = scope.run(() =>
    useUserSettings({
      settings: () => ({
        customInstructions: '',
        emailEnabled: false,
        emailAddress: '',
      }),
      visible: () => true,
      connected: () => false,
      save: (settings) => saved.push(settings),
    }),
  )!

  try {
    form.toggleEmail(true)

    assert.match(form.error.value, new RegExp('邮箱'))

    assert.equal(form.draft.value.emailEnabled, false)

    form.draft.value.emailAddress = 'recipient@example.com'

    form.toggleEmail(true)

    assert.match(form.error.value, new RegExp('连接电脑'))

    assert.equal(saved.length, 0)

    form.draft.value.emailEnabled = true

    form.toggleEmail(false)

    assert.equal(form.draft.value.emailEnabled, false)

    assert.equal(form.error.value, '')

    assert.equal(saved.length, 1)
  } finally {
    scope.stop()
  }
})

test('设置首次打开即可读取发信状态，重连不丢草稿，默认关闭并在保存后才更改偏好', async (context) => {
  context.mock.method(transport, 'request', async () => ({
    configured: true,
    defaultRecipient: 'recipient@example.com',
    configurationDirectory: 'D:/Private/CodeR',
    configurationFile: 'D:/Private/CodeR/agent.env',
  }))
  const saved: RemoteUserSettings[] = []
  const visible = ref(true)
  const connected = ref(true)
  const scope = effectScope()
  const form = scope.run(() =>
    useUserSettings({
      settings: () => ({
        customInstructions: '',
        emailEnabled: false,
        emailAddress: '',
      }),
      visible: () => visible.value,
      connected: () => connected.value,
      save: (settings) => {
        saved.push(settings)
      },
    }),
  )!

  context.after(() => scope.stop())

  await nextTick()

  assert.equal(form.configured.value, true)

  assert.equal(form.configurationDirectory.value, 'D:/Private/CodeR')

  await form.openConfiguration()

  assert.equal(form.openingConfiguration.value, false)

  assert.equal(form.draft.value.emailEnabled, false)

  assert.equal(form.draft.value.emailAddress, 'recipient@example.com')

  form.draft.value.customInstructions = '  使用中文  '

  connected.value = false

  await nextTick()

  connected.value = true

  await nextTick()

  assert.equal(form.draft.value.customInstructions, '  使用中文  ')

  assert.equal(saved.length, 0)

  form.draft.value.emailEnabled = true

  form.save()

  assert.deepEqual(saved, [
    {
      customInstructions: '使用中文',
      emailEnabled: true,
      emailAddress: 'recipient@example.com',
    },
  ])

  visible.value = false

  await nextTick()
})

test('未连接和无效收信地址不能启用通知，但不阻止保存关闭邮件的个性化提示词', () => {
  const saved: RemoteUserSettings[] = []
  const scope = effectScope()
  const form = scope.run(() =>
    useUserSettings({
      settings: () => ({
        customInstructions: '中文',
        emailEnabled: false,
        emailAddress: '',
      }),
      visible: () => true,
      connected: () => false,
      save: (settings) => {
        saved.push(settings)
      },
    }),
  )!

  form.draft.value.emailEnabled = true

  form.save()

  assert.match(form.error.value, new RegExp('邮箱'))

  form.draft.value.emailAddress = 'recipient@example.com'

  form.save()

  assert.match(form.error.value, new RegExp('连接电脑'))

  assert.equal(saved.length, 0)

  form.draft.value.emailEnabled = false

  form.save()

  assert.equal(saved.length, 1)

  form.draft.value.customInstructions = '   '

  form.save()

  assert.equal(saved[1].customInstructions, DEFAULT_CUSTOM_INSTRUCTIONS)

  scope.stop()
})

test('配置查询失败可重试，断线清空位置并释放加载状态，旧响应不覆盖新连接', async (context) => {
  const connected = ref(true)
  let finish!: (value: unknown) => void
  let failure = true
  let defer = false

  context.mock.method(transport, 'request', async () => {
    if (failure) {
      throw new Error('connection failed')
    }

    if (defer) {
      return new Promise((resolve) => {
        finish = resolve
      })
    }

    return {
      configured: false,
      defaultRecipient: '',
      configurationDirectory: 'D:/private/new',
      configurationFile: 'D:/private/new/agent.env',
    }
  })
  const scope = effectScope()
  const form = scope.run(() =>
    useUserSettings({
      settings: () => ({
        customInstructions: '',
        emailEnabled: false,
        emailAddress: '',
      }),
      visible: () => true,
      connected: () => connected.value,
      save: () => {},
    }),
  )!

  try {
    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.match(form.configurationError.value, new RegExp('重新获取'))

    failure = false

    await form.checkConfiguration()

    assert.equal(form.configurationDirectory.value, 'D:/private/new')

    assert.equal(form.configurationError.value, '')

    defer = true
    const pending = form.checkConfiguration()

    assert.equal(form.loading.value, true)

    connected.value = false

    await nextTick()

    assert.equal(form.loading.value, false)

    assert.equal(form.configurationDirectory.value, '')

    finish({ configurationDirectory: 'D:/private/old' })

    await pending

    assert.equal(form.configurationDirectory.value, '')
  } finally {
    scope.stop()
  }
})

test('打开目录时合并重复点击，关闭设置后的失败和销毁后的查询响应不会回写', async (context) => {
  const visible = ref(true)
  let rejectOpen!: (error: Error) => void
  let resolveStatus!: (value: unknown) => void
  let openCount = 0
  let deferredStatus = false

  context.mock.method(transport, 'request', async (action: string) => {
    if (action === 'settings.openConfiguration') {
      openCount++

      return new Promise((_resolve, reject) => {
        rejectOpen = reject
      })
    }

    if (deferredStatus) {
      return new Promise((resolve) => {
        resolveStatus = resolve
      })
    }

    return { configured: false, configurationDirectory: 'D:/current' }
  })
  const scope = effectScope()
  const form = scope.run(() =>
    useUserSettings({
      settings: () => ({
        customInstructions: '',
        emailEnabled: false,
        emailAddress: '',
      }),
      visible: () => visible.value,
      connected: () => true,
      save: () => {},
    }),
  )!

  try {
    await nextTick()

    const opening = form.openConfiguration()

    await form.openConfiguration()

    assert.equal(openCount, 1)

    visible.value = false

    await nextTick()

    rejectOpen(new Error('旧请求失败'))

    await opening

    assert.equal(form.configurationError.value, '')

    assert.equal(form.openingConfiguration.value, false)

    visible.value = true

    await nextTick()

    deferredStatus = true
    const pending = form.checkConfiguration()

    scope.stop()

    resolveStatus({ configurationDirectory: 'D:/obsolete' })

    await pending

    assert.equal(form.configurationDirectory.value, '')
  } finally {
    scope.stop()
  }
})

test('电脑配置卡片支持空态重试、复制、打开与局部错误，打开中不可重复提交', async () => {
  const props = ref({
    directory: '',
    file: '',
    connected: true,
    loading: false,
    opening: false,
    desktopAvailable: true,
    error: '',
  })
  let retried = 0
  let opened = 0
  let copied = ''
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/settings/ComputerConfigurationCard.vue',
      import.meta.url,
    ),
    { '@/components/AppIcon.vue': { render: () => null } },
    {
      uni: {
        setClipboardData: ({ data }: { data: string }) => {
          copied = data
        },
      },
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        ...props.value,
        onRetry: () => {
          retried++
        },
        onOpen: () => {
          opened++
        },
      }),
  })

  app.mount(root)

  try {
    const retry = find(
      root,
      (item) => item.type === 'button' && item.text.trim() === '重新获取',
    )!

    ;(retry.props.onClick as () => void)()

    assert.equal(retried, 1)

    props.value.directory =
      'D:/very-long-configuration-directory/中文用户/CodeR'

    props.value.file = props.value.directory + '/agent.env'

    await nextTick()

    const copy = find(
      root,
      (item) => item.props['aria-label'] === '复制配置路径',
    )!

    ;(copy.props.onClick as () => void)()

    assert.equal(copied, props.value.directory)

    const open = find(
      root,
      (item) =>
        item.type === 'button' &&
        item.props['aria-label'] === '在电脑打开配置目录',
    )!

    ;(open.props.onClick as () => void)()

    assert.equal(opened, 1)

    props.value.opening = true

    props.value.error = '请先登录 Windows'

    await nextTick()

    assert.equal(open.props.disabled, true)

    assert.equal(
      find(root, (item) => item.props.role === 'alert')?.text,
      props.value.error,
    )

    props.value.desktopAvailable = false

    await nextTick()

    assert.equal(
      find(root, (item) => item.props['aria-label'] === '在电脑打开配置目录'),
      undefined,
    )

    props.value.connected = false

    await nextTick()

    assert.equal(
      find(root, (item) => item.props['aria-label'] === '复制配置路径'),
      undefined,
    )
  } finally {
    app.unmount()
  }
})

test('设置中的截图开关共享实时状态，授权中禁用，授权失败显示原因，不支持时隐藏', async () => {
  const screenshot = {
    supported: ref(true),
    enabled: ref(false),
    requesting: ref(false),
    error: ref(''),
    suggestion: shallowRef(null),
    toggle: () => {
      screenshot.enabled.value = !screenshot.enabled.value
    },
    add: () => {},
    dismiss: () => {},
  }
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/settings/UserSettingsPanel.vue',
      import.meta.url,
    ),
    {
      '../../../../components/AppIcon.vue': { render: () => null },
      '../../../../components/AppInput.vue': { render: () => null },
      '../../../../store/appLock': {
        useAppLockStore: () => ({ native: false }),
      },
      '../../../../composables/useTheme': {
        useTheme: () => ({
          mode: ref('dark'),
          name: ref('dark'),
          color: ref('blue'),
          setMode: () => {},
          setColor: () => {},
        }),
      },
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        settings: {
          customInstructions: '',
          emailEnabled: false,
          emailAddress: '',
        },
        visible: false,
        connected: false,
        screenshot,
      }),
  })

  app.mount(root)
  const toggle = find(
    root,
    (element) => element.props['aria-label'] === '截图提醒',
  )!

  const instructions = find(
    root,
    (element) => element.props['aria-label'] === '智能体提示词',
  )!

  ;(instructions.props.onInput as (event: unknown) => void)({
    detail: { value: '自定义内容' },
  })

  await nextTick()

  assert.equal(instructions.props.value, '自定义内容')

  const reset = find(
    root,
    (element) =>
      element.type === 'button' && element.text.trim() === '恢复默认',
  )!

  ;(reset.props.onClick as () => void)()

  await nextTick()

  assert.equal(instructions.props.value, DEFAULT_CUSTOM_INSTRUCTIONS)

  assert.equal(toggle.props['aria-checked'], false)

  const emailToggle = find(
    root,
    (element) => element.props['aria-label'] === '任务完成邮件',
  )!

  assert.equal(emailToggle.props['aria-checked'], false)

  ;(emailToggle.props.onClick as () => void)()

  await nextTick()

  assert.equal(emailToggle.props['aria-checked'], false)

  assert.ok(find(root, (element) => element.text === '请输入有效的收信邮箱'))

  ;(toggle.props.onClick as () => void)()

  await nextTick()

  assert.equal(screenshot.enabled.value, true)

  assert.equal(toggle.props['aria-checked'], true)

  screenshot.requesting.value = true

  await nextTick()

  assert.equal(toggle.props.disabled, true)

  screenshot.error.value = '截图提醒需要允许读取相册'

  await nextTick()

  assert.ok(find(root, (element) => element.text === screenshot.error.value))

  screenshot.supported.value = false

  await nextTick()

  assert.equal(
    find(root, (element) => element.props['aria-label'] === '截图提醒'),
    undefined,
  )

  app.unmount()
})
