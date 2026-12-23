import assert from 'node:assert/strict'
import test from 'node:test'
import { nextTick, reactive } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

test('原生端指纹使用 PNG，通过后显示 CSS 对号，失败反馈保留在面板', async () => {
  let retries = 0
  const lock = reactive({
    panelVisible: true,
    privacyVisible: false,
    action: 'enable',
    busy: true,
    verified: false,
    hint: '请触碰手机指纹传感器',
    error: '',
    locked: false,
    credentialReady: true,
    method: 'fingerprint',
    authenticate: () => {},
    retryFingerprint: () => {
      retries++
    },
    useCredential: () => {},
    cancel: () => {},
  })
  const component = compileComponent(
    new URL('../src/components/AppLockScreen.vue', import.meta.url),
    {
      '../store/appLock': { useAppLockStore: () => lock },
      './AppIcon.vue': compileComponent(
        new URL('../src/components/AppIcon.vue', import.meta.url),
        {},
        {},
        'app',
      ),
    },
    {},
    'app',
  )
  const root = node('root')
  const app = renderer().createApp(component)

  app.mount(root)

  assert.equal(find(root, 'image')?.props.src, '/static/icons/fingerprint.png')

  assert.equal(find(root, 'svg'), undefined)

  assert.ok(find(root, (element) => element.props.class === 'app-lock-ring'))

  assert.equal(
    find(root, (element) => element.props.class === 'app-lock-primary'),
    undefined,
  )

  assert.equal(
    find(root, (element) => element.text.includes('重新启动')),
    undefined,
  )

  lock.method = 'credential'

  await nextTick()

  assert.equal(
    find(root, (element) => element.props.class === 'app-lock-primary'),
    undefined,
  )

  lock.method = 'fingerprint'

  assert.equal(
    find(root, (element) => element.props.class === 'app-lock-check'),
    undefined,
  )

  lock.busy = false

  lock.verified = true

  await nextTick()

  assert.equal(
    find(root, (element) => element.props.class === 'app-lock-ring'),
    undefined,
  )

  assert.ok(find(root, (element) => element.props.class === 'app-lock-check'))

  assert.equal(find(root, 'button'), undefined)

  assert.equal(
    find(root, (element) => element.props.class === 'app-lock-title')?.text,
    '验证通过',
  )

  lock.verified = false

  lock.locked = true

  lock.error = '指纹尝试次数过多，请使用系统锁屏密码'

  await nextTick()

  assert.equal(find(root, 'image')?.props.src, '/static/icons/fingerprint.png')

  assert.equal(
    find(root, (element) => element.props.role === 'alert')?.text,
    lock.error,
  )

  assert.equal(
    find(root, (element) => element.props.class === 'app-lock-primary')?.text,
    '重新验证指纹',
  )

  const retryButton = find(
    root,
    (element) => element.props.class === 'app-lock-primary',
  )!
  const onRetryClick = retryButton.props.onClick as () => void

  onRetryClick()

  assert.equal(retries, 1)

  assert.equal(
    find(root, (element) => element.props.class === 'app-lock-hint')?.text,
    '当前验证已结束，请点击按钮重新验证',
  )

  assert.equal(
    find(root, (element) => element.props.class === 'app-lock-title')?.text,
    '验证未通过',
  )

  lock.panelVisible = false

  lock.privacyVisible = true

  await nextTick()

  assert.equal(find(root, 'svg'), undefined)

  assert.equal(find(root, 'image'), undefined)

  assert.ok(find(root, (element) => element.props.class === 'app-lock-screen'))

  assert.equal(
    find(root, (element) => element.props.class === 'app-lock-card'),
    undefined,
  )

  lock.privacyVisible = false

  await nextTick()

  assert.equal(
    find(root, (element) => element.props.class === 'app-lock-screen'),
    undefined,
  )

  app.unmount()
})
