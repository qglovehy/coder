import assert from 'node:assert/strict'
import test from 'node:test'
import { createSSRApp, effectScope, nextTick } from 'vue'
import {
  createApplicationPinia,
  usePreferencesStore,
  useWorkspaceStore,
  useComposerStore,
  usePersistenceStore,
  useThreadStore,
  useApiConnectionsStore,
} from '../src/store'
import { setActivePinia } from 'pinia'
import { STORE_STORAGE_KEYS, createJsonStorage } from '../src/store/storage'
import { transport } from '../src/services/transport'
import { useApiConnections } from '../src/composables/useApiConnections'
import { useModelSettings } from '../src/composables/useModelSettings'
import { apiCliTypes, type CliProvider } from '@coder/protocol/apiConnections'

/** 创建只使用虚构数据的跨端本地存储，所有 Store 共用一个应用容器。
 * @param context 测试生命周期。
 */
function fixture(context: { after: (callback: () => void) => void }) {
  const disk = new Map<string, string>()
  let unavailable = false
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'uni')

  Object.defineProperty(globalThis, 'uni', {
    configurable: true,
    value: {
      getStorageSync: (key: string) => disk.get(key) || '',
      setStorageSync: (key: string, value: string) => {
        if (unavailable) {
          throw new Error('Storage unavailable')
        }

        disk.set(key, value)
      },
    },
  })
  const pinia = createApplicationPinia()

  createSSRApp({}).use(pinia)

  setActivePinia(pinia)

  context.after(() => {
    if (previous) {
      Object.defineProperty(globalThis, 'uni', previous)
    } else {
      Reflect.deleteProperty(globalThis, 'uni')
    }
  })

  return {
    disk,
    pinia,
    fail: (value: boolean) => {
      unavailable = value
    },
  }
}

test('统一 Store 入口持久化所有内置 CLI 和 API 模型偏好，瞬时状态及 Key 不落盘', (context) => {
  const f = fixture(context)
  const preferences = usePreferencesStore()
  const providers: CliProvider[] = [
    'codex',
    'deepseek',
    ...apiCliTypes.map(
      (_type, index) => `api-${String(index).repeat(32)}` as CliProvider,
    ),
  ]

  for (const [index, provider] of providers.entries()) {
    preferences.activateCli(provider)

    preferences.setThreadModelSettings('same-thread', {
      modelId: 'model-' + index,
      effort: index % 2 ? 'high' : '',
      fast: false,
    })
  }
  const stored = f.disk.get(STORE_STORAGE_KEYS.preferences)!

  useWorkspaceStore().draft = 'transient draft'

  useWorkspaceStore().connecting = true

  useThreadStore().error = 'runtime only'

  preferences.$patch({ apiKey: 'fixture-secret-never-persisted' } as never)

  assert.equal(f.disk.get(STORE_STORAGE_KEYS.preferences), stored)

  assert.equal(
    JSON.stringify([...f.disk.values()]).includes('fixture-secret'),
    false,
  )

  const restored = createApplicationPinia()

  createSSRApp({}).use(restored)

  setActivePinia(restored)

  for (const [index, provider] of providers.entries()) {
    const state = usePreferencesStore()

    state.activateCli(provider)

    assert.equal(
      state.threadModelSettings[state.modelContext]['same-thread'].modelId,
      'model-' + index,
    )
  }

  assert.equal(useWorkspaceStore().connecting, false)

  assert.equal(useWorkspaceStore().draft, '')
})

test('新聊天各 CLI 和 API 档位经真实持久化插件重启恢复，缺省执行字段不会覆盖存档', (context) => {
  fixture(context)
  const providers: CliProvider[] = [
    'codex',
    'deepseek',
    'api-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  ]
  const scope = effectScope()
  const settings = scope.run(useModelSettings)!
  const preferences = usePreferencesStore()

  for (const provider of providers) {
    preferences.activateCli(provider)

    settings.setModels([
      {
        id: provider + '-model',
        name: provider,
        isDefault: true,
        defaultEffort: 'low',
        efforts: ['low', 'high'],
        fastServiceTier: 'priority',
      },
    ])

    settings.effort.value = 'high'

    settings.fast.value = true
  }

  scope.stop()
  const restored = createApplicationPinia()

  createSSRApp({}).use(restored)

  setActivePinia(restored)
  const restoredScope = effectScope()
  const restoredSettings = restoredScope.run(useModelSettings)!

  try {
    for (const provider of providers) {
      usePreferencesStore().activateCli(provider)

      restoredSettings.setModels([
        {
          id: provider + '-model',
          name: provider,
          isDefault: true,
          defaultEffort: 'low',
          efforts: ['low', 'high'],
          fastServiceTier: 'priority',
        },
      ])

      restoredSettings.restoreExecution({ provider })

      assert.equal(restoredSettings.model.value, provider + '-model')

      assert.equal(restoredSettings.effort.value, 'high')

      assert.equal(restoredSettings.fast.value, true)
    }
  } finally {
    restoredScope.stop()
  }
})

test('小R侧栏开关默认显示，关闭后跨重启保留并可再开启', (context) => {
  const { disk } = fixture(context)
  const preferences = usePreferencesStore()

  assert.equal(preferences.assistantVisible, true)

  assert.equal(preferences.assistantWorkspaceVisible, true)

  preferences.assistantWorkspaceVisible = false

  assert.equal(preferences.assistantVisible, true)

  preferences.assistantVisible = false

  assert.equal(
    JSON.parse(disk.get(STORE_STORAGE_KEYS.preferences)!).assistantVisible,
    false,
  )

  const restored = createApplicationPinia()

  createSSRApp({}).use(restored)

  setActivePinia(restored)

  assert.equal(usePreferencesStore().assistantVisible, false)

  assert.equal(usePreferencesStore().assistantWorkspaceVisible, false)

  usePreferencesStore().assistantVisible = true

  assert.equal(
    JSON.parse(disk.get(STORE_STORAGE_KEYS.preferences)!).assistantVisible,
    true,
  )
})

test('草稿由 Pinia 统一提交，存储失败不更新共享快照，恢复后可以重试', (context) => {
  const f = fixture(context)
  const store = useComposerStore()
  const first = {
    version: 1 as const,
    drafts: { first: { text: 'saved', attachments: [] } },
    queue: [],
  }

  store.save(first)

  f.fail(true)
  const next = {
    ...first,
    drafts: { first: { text: 'unsaved', attachments: [] } },
  }

  assert.throws(() => store.save(next), new RegExp('Storage unavailable'))

  assert.equal(store.archive.drafts.first.text, 'saved')

  assert.match(usePersistenceStore().errors.composer, new RegExp('暂未保存'))

  f.fail(false)

  store.save(next)

  assert.equal(
    JSON.parse(f.disk.get(STORE_STORAGE_KEYS.composer)!).drafts.first.text,
    'unsaved',
  )

  assert.equal(usePersistenceStore().errors.composer, undefined)

  assert.equal(store.load().drafts.first.text, 'unsaved')
})

test('损坏的偏好与草稿保留磁盘原文，JSON 存储校验失败不执行写入', (context) => {
  const f = fixture(context)

  f.disk.set(STORE_STORAGE_KEYS.preferences, '{broken')

  f.disk.set(STORE_STORAGE_KEYS.composer, '{broken')

  usePreferencesStore().sidebarCollapsed = true

  assert.equal(f.disk.get(STORE_STORAGE_KEYS.preferences), '{broken')

  assert.match(
    usePersistenceStore().errors.preferences,
    new RegExp('原始存档已保留'),
  )

  assert.throws(() => useComposerStore().load())

  assert.equal(f.disk.get(STORE_STORAGE_KEYS.composer), '{broken')
  let writes = 0
  const storage = createJsonStorage(
    'test',
    (value) => {
      if (typeof value !== 'number') {
        throw new Error('Invalid record')
      }

      return value
    },
    () => 0,
    {
      read: () => '',
      write: () => {
        writes++
      },
    },
  )

  assert.equal(storage.read(), 0)

  assert.throws(
    () => storage.write('bad' as never),
    new RegExp('Invalid record'),
  )

  assert.equal(writes, 0)
})

test('多个 API 接入视图共享同一 Pinia 状态、刷新请求与事件订阅', async (context) => {
  const f = fixture(context)
  let subscriptions = 0
  let statusReads = 0
  const previous = transport.status.value

  transport.status.value = 'connected'

  context.mock.method(transport, 'subscribe', () => {
    subscriptions++

    return () => {}
  })

  context.mock.method(transport, 'request', async (action) => {
    if (action === 'device.status') {
      statusReads++

      return { capabilities: ['api.connections'] }
    }

    return { revision: 1, connections: [] }
  })
  const scope = effectScope()
  const first = scope.run(() => useApiConnections())!
  const second = scope.run(() => useApiConnections())!

  try {
    await Promise.all([first.refresh(), second.refresh()])

    await nextTick()

    assert.equal(subscriptions, 1)

    assert.equal(statusReads, 1)

    first.visible.value = true

    assert.equal(second.visible.value, true)

    assert.equal(f.disk.has(STORE_STORAGE_KEYS.preferences), false)
  } finally {
    useApiConnectionsStore(f.pinia).$dispose()

    scope.stop()

    transport.status.value = previous
  }
})
