import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { usePreferencesStore } from '../src/store/preferences'
import { normalizePreferences } from '../src/plugins/persist'
import { useConnectionAddress } from '../src/composables/useConnectionAddress'
import { useModelSettings } from '../src/composables/useModelSettings'
import {
  DEFAULT_MODEL,
  defaultModelSettings,
} from '../src/services/modelSettings'
import {
  cliLabel,
  isCliProvider,
  defaultCliProfile,
} from '../src/services/cliProfiles'

test('Codex2、Codex3 自动补齐旧配置，账号模型偏好和同 ID 会话配置分别保存恢复', () => {
  setActivePinia(createPinia())
  const preferences = usePreferencesStore()
  const old = normalizePreferences({
    agentUrl: 'ws://pc:8787',
    modelId: 'primary-model',
    effort: 'high',
  })

  assert.equal(
    old.cliProfiles!.codex2.modelId,
    defaultCliProfile('codex').modelId,
  )

  assert.equal(isCliProvider('codex2'), true)

  assert.equal(cliLabel('codex2'), 'Codex')

  assert.equal(
    old.cliProfiles!.codex3.modelId,
    defaultCliProfile('codex').modelId,
  )

  assert.equal(isCliProvider('codex3'), true)

  assert.equal(cliLabel('codex3'), 'Codex')

  preferences.$patch(old)

  preferences.setThreadModelSettings('same-id', {
    modelId: 'primary-model',
    effort: 'high',
    fast: false,
  })

  preferences.activateCli('codex2')

  assert.equal(preferences.modelContext, 'ws://pc:8787#codex2')

  preferences.modelId = 'secondary-model'

  preferences.setThreadModelSettings('same-id', {
    modelId: 'secondary-model',
    effort: 'medium',
    fast: true,
  })

  const restored = normalizePreferences(preferences.$state)

  assert.equal(restored.cliProvider, 'codex2')

  assert.equal(restored.cliProfiles!.codex.modelId, 'primary-model')

  assert.equal(restored.cliProfiles!.codex2.modelId, 'secondary-model')

  assert.equal(
    restored.threadModelSettings!['ws://pc:8787']['same-id'].modelId,
    'primary-model',
  )

  assert.equal(
    restored.threadModelSettings!['ws://pc:8787#codex2']['same-id'].modelId,
    'secondary-model',
  )

  preferences.activateCli('codex3')

  assert.equal(preferences.modelContext, 'ws://pc:8787#codex3')

  preferences.modelId = 'third-model'

  const thirdRestored = normalizePreferences(preferences.$state)

  assert.equal(thirdRestored.cliProfiles!.codex3.modelId, 'third-model')

  assert.equal(
    thirdRestored.threadModelSettings!['ws://pc:8787#codex3'],
    undefined,
  )

  preferences.activateCli('codex')

  assert.equal(preferences.modelId, 'primary-model')
})

for (const provider of ['grok', 'deepseek'] as const) {
  test(provider + ' 模型默认值、同 ID 会话配置和持久化与其他 CLI 分离', () => {
    setActivePinia(createPinia())
    const preferences = usePreferencesStore()

    preferences.agentUrl = 'ws://pc:8787'

    preferences.setThreadModelSettings('same-id', {
      modelId: 'codex-model',
      effort: 'high',
      fast: true,
    })

    preferences.activateCli(provider)

    assert.equal(preferences.agentContext, 'ws://pc:8787#' + provider)

    assert.equal(preferences.modelId, 'default')

    assert.equal(preferences.effort, '')

    assert.equal(preferences.fast, false)

    preferences.setThreadModelSettings('same-id', {
      modelId: 'grok-test',
      effort: '',
      fast: false,
    })
    const saved = normalizePreferences(preferences.$state)

    assert.equal(saved.cliProvider, provider)

    assert.equal(
      saved.threadModelSettings!['ws://pc:8787']['same-id'].modelId,
      'codex-model',
    )

    assert.equal(
      saved.threadModelSettings!['ws://pc:8787#' + provider]['same-id'].modelId,
      'grok-test',
    )

    assert.equal(saved.cliProfiles![provider].effort, '')

    assert.deepEqual(
      defaultModelSettings(
        [
          {
            id: 'grok-test',
            name: 'Grok Test',
            isDefault: true,
            efforts: [],
            defaultEffort: '',
          },
        ],
        provider,
      ),
      { modelId: 'grok-test', effort: '', fast: false, name: 'Grok Test' },
    )
  })
}

test('连续切换和冷启动共用连接配置，相同 ID 的会话模型和完成标识按 CLI 隔离', () => {
  setActivePinia(createPinia())
  const preferences = usePreferencesStore()

  preferences.$patch({
    agentUrl: 'ws://pc:8787',
    agentToken: 'shared-token',
    modelId: 'codex-custom',
    effort: 'max',
    fast: true,
  })

  preferences.connectionAddresses.local = preferences.agentUrl

  preferences.setThreadModelSettings('same-id', {
    modelId: 'codex-custom',
    effort: 'max',
    fast: true,
  })

  preferences.activateCli('codex2')

  assert.equal(preferences.agentUrl, 'ws://pc:8787')

  assert.equal(preferences.agentToken, 'shared-token')

  assert.equal(preferences.modelId, DEFAULT_MODEL)

  assert.equal(preferences.fast, false)

  preferences.modelId = 'secondary-model'

  preferences.setThreadModelSettings('same-id', {
    modelId: 'secondary-model',
    effort: '',
    fast: false,
  })

  preferences.setCompletedThread('same-id', true)

  assert.equal(useConnectionAddress().url.value, 'ws://pc:8787')

  preferences.activateCli('codex')

  assert.equal(preferences.modelId, 'codex-custom')

  assert.equal(preferences.fast, true)

  assert.equal(
    preferences.completedThreads[preferences.agentContext],
    undefined,
  )

  const restored = normalizePreferences(
    JSON.parse(JSON.stringify(preferences.$state)),
  )

  assert.equal(restored.agentToken, 'shared-token')

  assert.equal(restored.cliProfiles!.codex2.modelId, 'secondary-model')

  assert.equal(
    restored.threadModelSettings!['ws://pc:8787']['same-id'].modelId,
    'codex-custom',
  )

  assert.equal(
    restored.threadModelSettings!['ws://pc:8787#codex2']['same-id'].modelId,
    'secondary-model',
  )
})

test('切换 Codex 账号默认使用高档位，切换后仍可手动调整', () => {
  setActivePinia(createPinia())
  const preferences = usePreferencesStore()
  const scope = effectScope()
  const settings = scope.run(() => useModelSettings())!

  try {
    for (const provider of ['codex2', 'codex3', 'codex'] as const) {
      preferences.cliProfiles[provider].effort = 'low'

      preferences.activateCli(provider)

      assert.equal(settings.effort.value, 'high')

      settings.effort.value = 'low'

      assert.equal(settings.effort.value, 'low')
    }
  } finally {
    scope.stop()
  }
})
