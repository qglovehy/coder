import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref, shallowRef } from 'vue'
import { createPinia } from 'pinia'
import { fullStackPromptDescription } from '@coder/protocol/promptLibrary'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'
import { transport } from '../src/services/transport'

test('邮件开关通过实际组件即时提交且保留面板，未保存提示词不被带入', async (context) => {
  context.mock.method(transport, 'request', async () => ({
    configured: true,
    defaultRecipient: 'recipient@example.com',
  }))
  const settings = ref({
    customInstructions: '已保存提示词',
    emailEnabled: false,
    emailAddress: 'recipient@example.com',
  })
  const saved: { automatic?: boolean; emailEnabled: boolean }[] = []
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/settings/UserSettingsPanel.vue',
      import.meta.url,
    ),
    {
      './DesktopPetSettings.vue': { render: () => null },
      '@/store/appLock': { useAppLockStore: () => ({ native: false }) },
      '@/composables/useTheme': {
        useTheme: () => ({
          mode: ref('dark'),
          color: ref('default'),
          name: ref('dark'),
          setMode: () => {},
        }),
      },
      '@/composables/usePhoneNotificationSettings': {
        usePhoneNotificationSettings: () => ({
          visible: ref(false),
          sending: ref(false),
          result: ref({}),
          sendTest: () => {},
        }),
      },
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        settings: settings.value,
        visible: true,
        connected: true,
        screenshot: { supported: ref(false) },
        onSave: (value: typeof settings.value, automatic?: boolean) => {
          settings.value = value

          saved.push({ automatic, emailEnabled: value.emailEnabled })
        },
      }),
  })

  app.use(createPinia())

  app.mount(root)

  try {
    await nextTick()
    const prompt = find(
      root,
      (element) => element.props['aria-label'] === '智能体提示词',
    )!

    ;(prompt.props.onInput as (event: unknown) => void)({
      detail: { value: '未保存提示词' },
    })

    const features = find(
      root,
      (element) => element.props['aria-label'] === '功能',
    )!

    ;(features.props.onClick as () => void)()

    await nextTick()
    const toggle = find(
      root,
      (element) => element.props['aria-label'] === '任务完成邮件',
    )!

    ;(toggle.props.onClick as () => void)()

    await nextTick()

    assert.equal(toggle.props['aria-checked'], true)

    assert.equal(settings.value.emailEnabled, true)

    assert.equal(settings.value.customInstructions, '已保存提示词')

    assert.equal(prompt.props.value, '未保存提示词')

    ;(toggle.props.onClick as () => void)()

    await nextTick()

    assert.equal(toggle.props['aria-checked'], false)

    assert.deepEqual(saved, [
      { automatic: true, emailEnabled: true },
      { automatic: true, emailEnabled: false },
    ])

    assert.ok(
      find(root, (element) => element.props['aria-label'] === '应用与电脑设置'),
    )
  } finally {
    app.unmount()
  }
})

test('设置分类切换时日志独立且保留提示词草稿', async (context) => {
  let desktop = false
  const requests: string[] = []

  context.mock.method(transport, 'request', async (action: string) => {
    requests.push(action)

    return {
      configured: false,
      dockerAvailable: !desktop,
    }
  })
  const connected = ref(false)
  const saved: unknown[] = []
  const savedDescriptions: unknown[] = []
  let testedNotifications = 0
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/settings/UserSettingsPanel.vue',
      import.meta.url,
    ),
    {
      './DesktopPetSettings.vue': { render: () => null },
      '@/components/AppIcon.vue': { render: () => null },
      '@/store/appLock': { useAppLockStore: () => ({ native: false }) },
      '@/composables/useTheme': {
        useTheme: () => ({
          mode: ref('dark'),
          color: ref('default'),
          name: ref('dark'),
          setMode: () => {},
        }),
      },
      '@/composables/usePhoneNotificationSettings': {
        usePhoneNotificationSettings: () => ({
          visible: ref(true),
          sending: ref(false),
          result: ref({ error: '', message: '' }),
          sendTest: () => testedNotifications++,
        }),
      },
    },
  )
  const screenshot = {
    supported: ref(false),
    enabled: ref(false),
    requesting: ref(false),
    error: ref(''),
    suggestion: shallowRef(null),
    toggle: () => {},
    add: () => {},
    dismiss: () => {},
  }
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        settings: {
          customInstructions: '',
          emailEnabled: false,
          emailAddress: '',
        },
        visible: true,
        connected: connected.value,
        screenshot,
        onSave: (
          settings: unknown,
          _: unknown,
          categories?: import('@coder/protocol/promptLibrary').PromptCategories,
        ) => {
          saved.push(settings)

          savedDescriptions.push(categories?.categories[0]?.description)
        },
      }),
  })

  app.use(createPinia())

  app.mount(root)

  try {
    const categories = find(
      root,
      (element) => element.props['aria-label'] === '设置分类',
    )!
    const labels = [
      '外观',
      '小R同学',
      '功能',
      '智能体',
      '归档会话',
      '日志',
      '工具',
      '配置',
    ]

    assert.deepEqual(
      categories.children
        .filter((element) => element.type === 'button')
        .map((element) => element.props['aria-label']),
      labels,
    )

    for (const label of labels) {
      assert.ok(find(root, (element) => element.props['aria-label'] === label))
    }

    assert.equal(
      find(
        root,
        (element) =>
          element.type === 'button' &&
          ['通知', '电脑'].includes(element.text.trim()),
      ),
      undefined,
    )

    const appearance = find(
      root,
      (element) => element.props['aria-label'] === '外观设置',
    )!
    const featureContent = find(
      root,
      (element) => element.props.class === 'settings-features',
    )!
    const instructions = find(root, (element) =>
      String(element.props.class).includes('prompt-settings-section'),
    )!
    const testNotification = find(
      root,
      (element) => element.props['aria-label'] === '发送测试通知',
    )!

    assert.notEqual(appearance.style.display, 'none')

    assert.equal(featureContent.style.display, 'none')

    assert.equal(instructions.style.display, 'none')

    const features = find(
      root,
      (element) => element.props['aria-label'] === '功能',
    )!

    ;(features.props.onClick as () => void)()

    await nextTick()

    assert.equal(appearance.style.display, 'none')

    assert.notEqual(featureContent.style.display, 'none')

    assert.equal(instructions.style.display, 'none')

    const serviceGroup = featureContent.children[0]

    assert.equal(serviceGroup.props['aria-label'], '电脑服务')

    assert.ok(
      find(
        serviceGroup.children[1],
        (element) => element.props['aria-label'] === '开机自启动',
      ),
    )

    const sendTest = testNotification.props.onClick as () => void

    sendTest()

    assert.equal(testedNotifications, 1)

    assert.ok(
      find(root, (element) => element.props['aria-label'] === '任务完成邮件'),
    )

    assert.ok(
      find(
        root,
        (element) =>
          element.type === 'button' && element.text.trim() === '保存设置',
      ),
    )
    const prompt = find(
      root,
      (element) => element.props['aria-label'] === '智能体',
    )!

    ;(prompt.props.onClick as () => void)()

    await nextTick()

    assert.notEqual(instructions.style.display, 'none')

    assert.equal(featureContent.style.display, 'none')
    const textarea = find(
      root,
      (element) => element.props['aria-label'] === '智能体提示词',
    )!

    ;(textarea.props.onInput as (event: unknown) => void)({
      detail: { value: '保留这个提示词草稿' },
    })

    await nextTick()

    const description = find(
      root,
      (element) => element.props['aria-label'] === '智能体描述',
    )!

    assert.equal(description.props.value, fullStackPromptDescription)

    ;(description.props.onInput as (event: unknown) => void)({
      detail: { value: '适合开发和验收' },
    })

    await nextTick()
    const theme = find(
      root,
      (element) => element.props['aria-label'] === '外观',
    )!

    ;(theme.props.onClick as () => void)()

    await nextTick()

    ;(prompt.props.onClick as () => void)()

    await nextTick()

    assert.equal(textarea.props.value, '保留这个提示词草稿')

    assert.equal(description.props.value, '适合开发和验收')

    const selectFeatures = features.props.onClick as () => void

    selectFeatures()

    await nextTick()

    const email = find(
      root,
      (element) => element.props['aria-label'] === '收信邮箱',
    )!
    const enterEmail = email.props.onInput as (event: unknown) => void

    enterEmail({ detail: { value: 'recipient@example.com' } })

    await nextTick()
    const save = find(
      root,
      (element) =>
        element.type === 'button' && element.text.trim() === '保存设置',
    )!
    const saveSettings = save.props.onClick as () => void

    saveSettings()

    assert.deepEqual(saved, [
      {
        customInstructions: '保留这个提示词草稿',
        emailEnabled: false,
        emailAddress: 'recipient@example.com',
      },
    ])

    assert.deepEqual(savedDescriptions, ['适合开发和验收'])

    const configuration = find(
      root,
      (element) => element.props['aria-label'] === '配置',
    )!
    const selectConfiguration = configuration.props.onClick as () => void

    selectConfiguration()

    await nextTick()

    assert.equal(instructions.style.display, 'none')

    const logs = find(
      root,
      (element) => element.props['aria-label'] === '日志',
    )!

    ;(logs.props.onClick as () => void)()

    await nextTick()

    assert.notEqual(
      find(root, (element) => element.props['aria-label'] === '日志管理')!.style
        .display,
      'none',
    )

    connected.value = true

    await new Promise((ready) => setImmediate(ready))
    const backup = find(
      categories,
      (element) => element.props['aria-label'] === '备份与恢复',
    )!

    assert.equal(
      find(categories, (element) => element.props['aria-label'] === '代理'),
      undefined,
    )

    ;(backup.props.onClick as () => void)()

    await nextTick()

    for (const label of ['下载配置备份', '导入配置备份']) {
      const button = find(
        root,
        (element) => element.type === 'button' && element.text.trim() === label,
      )

      assert.equal(button?.props.disabled, false)
    }

    selectConfiguration()

    connected.value = false

    await nextTick()

    desktop = true

    connected.value = true

    await new Promise((ready) => setImmediate(ready))

    assert.equal(
      find(
        categories,
        (element) => element.props['aria-label'] === '备份与恢复',
      ),
      undefined,
    )
  } finally {
    app.unmount()
  }
})

test('存储迁移只在代理支持时显示，迁移重连期间保持面板，切换到不支持的电脑时退出', async (context) => {
  context.mock.method(transport, 'request', async () => ({ configured: false }))
  const available = ref(false)
  const connected = ref(true)
  const initialSection = ref('storage')
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/settings/UserSettingsPanel.vue',
      import.meta.url,
    ),
    {
      './DesktopPetSettings.vue': { render: () => null },
      './StorageMigrationCard.vue': {
        render: () => h('view', { role: 'region', 'aria-label': '存储迁移' }),
      },
      '@/store/appLock': { useAppLockStore: () => ({ native: false }) },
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
        visible: true,
        connected: connected.value,
        initialSection: initialSection.value,
        storageMigrationAvailable: available.value,
        screenshot: { supported: ref(false) },
      }),
  })

  app.use(createPinia())

  app.mount(root)

  try {
    const entry = () =>
      find(
        root,
        (item) =>
          item.type === 'button' && item.props['aria-label'] === '存储迁移',
      )
    const card = () =>
      find(
        root,
        (item) =>
          item.props.role === 'region' &&
          item.props['aria-label'] === '存储迁移',
      )
    const appearance = () =>
      find(root, (item) => item.props['aria-label'] === '外观设置')

    assert.equal(entry(), undefined)

    assert.equal(card(), undefined)

    assert.notEqual(appearance()!.style.display, 'none')

    available.value = true

    await nextTick()

    ;(entry()?.props.onClick as () => void)()

    await nextTick()
    const opened = card()

    assert.ok(opened)

    connected.value = false

    await nextTick()

    assert.equal(card(), opened)

    available.value = false

    connected.value = true

    await nextTick()

    assert.equal(entry(), undefined)

    assert.equal(card(), undefined)

    assert.notEqual(appearance()!.style.display, 'none')
  } finally {
    app.unmount()
  }
})
