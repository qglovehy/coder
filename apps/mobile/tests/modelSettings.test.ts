import assert from 'node:assert/strict'
import { test } from 'node:test'
import { effectScope, nextTick, ref, watch } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useModelSettings } from '../src/composables/useModelSettings'
import {
  defaultModelSettings,
  modelEfforts,
  resolveModelSettings,
} from '../src/services/modelSettings'
import { usePreferencesStore } from '../src/store/preferences'
import { normalizePreferences } from '../src/plugins/persist'
import type { RemoteModel } from '../src/types/protocol'

const models: RemoteModel[] = [
  {
    id: 'gpt-6.1-sol',
    name: 'GPT-6.1 Sol',
    isDefault: false,
    defaultEffort: 'high',
    efforts: ['ultra', 'medium', 'low', 'high', 'max', 'xhigh'],
    fastServiceTier: 'priority',
  },
  {
    id: 'other',
    name: 'Other',
    isDefault: true,
    defaultEffort: 'low',
    efforts: ['low', 'high'],
  },
]

test('各 Codex 账号新配置默认高档位，CLI 的低档位默认不覆盖应用默认，已保存选择继续保留', () => {
  for (const provider of ['codex', 'codex2', 'codex3'] as const) {
    assert.equal(normalizePreferences({ cliProvider: provider }).effort, 'high')

    assert.equal(
      defaultModelSettings([{ ...models[0], defaultEffort: 'low' }], provider)
        ?.effort,
      'high',
    )
  }

  assert.equal(normalizePreferences({ effort: 'low' }).effort, 'low')

  assert.equal(
    resolveModelSettings(models, models[0].id, 'low', false).effort,
    'low',
  )

  assert.equal(
    defaultModelSettings([{ ...models[0], efforts: ['low', 'medium'] }]),
    null,
    '目录没有高档位时不能伪造恢复默认成功',
  )
})

test('GPT API 恢复默认优先高档位，兼容不支持高的模型和其他接入的真实默认', () => {
  const provider = 'api-0123456789abcdef0123456789abcdef'
  const gpt = { ...models[0], isDefault: true, defaultEffort: 'low' }

  assert.equal(defaultModelSettings([gpt], provider)?.effort, 'high')

  assert.equal(
    defaultModelSettings([{ ...gpt, efforts: ['low', 'medium'] }], provider)
      ?.effort,
    'low',
  )

  assert.equal(
    defaultModelSettings([{ ...gpt, efforts: [], defaultEffort: '' }], provider)
      ?.effort,
    '',
  )

  assert.equal(defaultModelSettings([models[1]], provider)?.effort, 'low')

  assert.equal(defaultModelSettings([gpt], 'grok')?.effort, 'low')

  assert.equal(defaultModelSettings([], provider), null)
})

test('切换 GPT 模型默认高档位，重复选择和恢复配置保留手动档位，不支持高时使用真实能力', () => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const settings = scope.run(useModelSettings)!
  const catalog = [
    ...models,
    { ...models[0], id: 'gpt-second', name: 'GPT Second' },
    {
      ...models[0],
      id: 'gpt-limited',
      efforts: ['low', 'medium'],
      defaultEffort: 'low',
    },
  ]

  try {
    settings.setModels(catalog)

    settings.effort.value = 'ultra'

    settings.selectModel('gpt-second')

    assert.equal(settings.effort.value, 'high')

    settings.effort.value = 'low'

    settings.selectModel('gpt-second')

    assert.equal(settings.effort.value, 'low')

    settings.selectModel('gpt-6.1-sol')

    assert.equal(settings.effort.value, 'high')

    settings.restoreExecution({ provider: 'codex', effort: 'ultra' })

    settings.setModels(catalog)

    assert.equal(settings.effort.value, 'ultra')

    settings.selectModel('gpt-limited')

    assert.equal(settings.effort.value, 'low')

    settings.selectModel('other')

    assert.equal(settings.effort.value, 'low')
  } finally {
    scope.stop()
  }
})

test('重复恢复相同模型目录和选择不触发渲染或偏好写入，能力变化仍立即更新', () => {
  setActivePinia(createPinia())
  const preferences = usePreferencesStore()
  const scope = effectScope()
  const settings = scope.run(useModelSettings)!

  settings.setModels(structuredClone(models))
  const original = settings.models.value
  let changes = 0
  let writes = 0
  const stop = preferences.$subscribe(() => writes++, { flush: 'sync' })

  scope.run(() => watch(settings.models, () => changes++, { flush: 'sync' }))

  try {
    for (let index = 0; index < 100; index++) {
      settings.setModels(structuredClone(models))

      settings.restoreExecution({
        provider: 'codex',
        model: settings.model.value,
        effort: settings.effort.value,
        fast: settings.fast.value,
      })
    }

    assert.equal(settings.models.value, original)

    assert.equal(changes, 0)

    assert.equal(writes, 0)

    settings.setModels(
      models.map((model) => ({ ...model, fastServiceTier: undefined })),
    )

    assert.equal(changes, 1)

    assert.equal(settings.models.value[0].fastServiceTier, undefined)
  } finally {
    stop()

    scope.stop()
  }
})

test('默认指定 GPT-6.1 Sol 高强度，滑块仅使用模型真实档位，未知旧偏好可修复', () => {
  assert.deepEqual(modelEfforts(models[0]), [
    'low',
    'medium',
    'high',
    'xhigh',
    'max',
    'ultra',
  ])

  assert.deepEqual(resolveModelSettings(models, '', '', false), {
    model: 'gpt-6.1-sol',
    effort: 'high',
    fast: false,
  })

  assert.deepEqual(resolveModelSettings(models, 'other', 'ultra', true), {
    model: 'other',
    effort: 'high',
    fast: false,
  })

  assert.equal(normalizePreferences({}).modelId, 'gpt-6.1-sol')

  assert.equal(normalizePreferences({ modelId: '', effort: '' }).effort, 'high')

  assert.equal(normalizePreferences({ fast: 'true' }).fast, false)
})

test('模型、强度和 Fast 可持久化，恢复默认同时关闭 Fast，不支持模型不能伪造默认成功', async () => {
  setActivePinia(createPinia())
  const preferences = usePreferencesStore()
  const scope = effectScope()
  const settings = scope.run(useModelSettings)!

  settings.setModels(models)

  settings.effort.value = 'ultra'

  settings.fast.value = true

  await nextTick()

  assert.equal(preferences.fast, true)

  assert.equal(preferences.effort, 'ultra')

  assert.equal(settings.resetModelSettings(), true)

  await nextTick()

  assert.equal(preferences.modelId, 'gpt-6.1-sol')

  assert.equal(preferences.effort, 'high')

  assert.equal(preferences.fast, false)

  settings.fast.value = true

  settings.selectModel('other')

  assert.equal(settings.fast.value, false)

  settings.setModels(models.slice(1))

  assert.equal(settings.resetModelSettings(), false)

  assert.equal(settings.model.value, 'other')

  scope.stop()
})

test('会话模型独立保存，连续切换不会串写，重新打开应用可恢复', () => {
  setActivePinia(createPinia())
  const preferences = usePreferencesStore()
  const thread = ref('first')
  const scope = effectScope()

  preferences.agentUrl = 'ws://first-agent'
  const settings = scope.run(() => useModelSettings(() => thread.value))!

  try {
    settings.setModels(models)

    settings.effort.value = 'ultra'

    settings.fast.value = true

    thread.value = 'second'

    assert.equal(settings.model.value, 'gpt-6.1-sol')

    assert.equal(settings.effort.value, 'high')

    assert.equal(settings.fast.value, false)

    settings.selectModel('other')

    thread.value = 'first'

    assert.equal(settings.model.value, 'gpt-6.1-sol')

    assert.equal(settings.effort.value, 'ultra')

    assert.equal(settings.fast.value, true)

    assert.equal(preferences.effort, 'high')

    assert.equal(preferences.fast, false)

    settings.clearModels()

    assert.equal(settings.effort.value, 'ultra')

    settings.setModels(models)

    assert.equal(settings.fast.value, true)

    const archived = normalizePreferences(
      JSON.parse(JSON.stringify(preferences.$state)),
    )

    setActivePinia(createPinia())

    usePreferencesStore().$patch(archived)
    const restoredScope = effectScope()
    const restored = restoredScope.run(() =>
      useModelSettings(() => thread.value),
    )!

    try {
      restored.setModels(models)

      assert.equal(restored.effort.value, 'ultra')

      assert.equal(restored.fast.value, true)

      thread.value = 'second'

      assert.equal(restored.model.value, 'other')

      assert.equal(restored.effort.value, 'high')

      assert.equal(restored.fast.value, false)
    } finally {
      restoredScope.stop()
    }
  } finally {
    scope.stop()
  }
})

test('新会话首次创建保留选择，电脑隔离配置，失效模型按最新目录修正', () => {
  setActivePinia(createPinia())
  const preferences = usePreferencesStore()
  const thread = ref('')
  const scope = effectScope()

  preferences.agentUrl = 'ws://first-agent'
  const settings = scope.run(() => useModelSettings(() => thread.value))!

  try {
    settings.setModels(models)

    settings.effort.value = 'high'

    settings.fast.value = true

    thread.value = 'created'

    assert.equal(settings.effort.value, 'high')

    assert.equal(settings.fast.value, true)

    settings.effort.value = 'ultra'

    preferences.agentUrl = 'ws://second-agent'

    assert.equal(settings.models.value.length, 0)

    settings.setModels(models)

    assert.equal(settings.effort.value, 'high')

    settings.selectModel('other')

    preferences.agentUrl = 'ws://first-agent'

    assert.equal(settings.model.value, 'gpt-6.1-sol')

    assert.equal(settings.effort.value, 'ultra')

    assert.equal(settings.fast.value, true)

    settings.setModels(models.slice(1))

    assert.equal(settings.model.value, 'other')

    assert.equal(settings.effort.value, 'high')

    assert.equal(settings.fast.value, false)

    assert.deepEqual(
      preferences.threadModelSettings['ws://first-agent'].created,
      {
        modelId: 'other',
        effort: 'high',
        fast: false,
      },
    )

    settings.setModels(models)

    thread.value = ''

    assert.equal(settings.effort.value, 'high')

    assert.equal(settings.fast.value, true)
  } finally {
    scope.stop()
  }
})

test('旧配置没有会话记录时保持默认，损坏会话配置不污染可用记录', () => {
  assert.deepEqual(normalizePreferences({}).threadModelSettings, {})

  assert.deepEqual(
    normalizePreferences({
      threadModelSettings: {
        'ws://agent': {
          first: { modelId: 'other', effort: 'high', fast: true },
          second: { modelId: 'gpt-6.1-sol', effort: 'medium', fast: 'true' },
          broken: null,
          missing: { modelId: 'other' },
        },
        invalid: [],
      },
    } as unknown).threadModelSettings,
    {
      'ws://agent': {
        first: { modelId: 'other', effort: 'high', fast: true },
        second: { modelId: 'gpt-6.1-sol', effort: 'medium', fast: false },
      },
    },
  )
})

test('仅切换接入时保留本机模型档位和 Fast，显式执行配置仍覆盖本机偏好', () => {
  setActivePinia(createPinia())
  const preferences = usePreferencesStore()
  const scope = effectScope()
  const settings = scope.run(useModelSettings)!

  try {
    settings.setModels(models)

    settings.effort.value = 'ultra'

    settings.fast.value = true

    preferences.activateCli('grok')

    settings.setModels([models[1]])

    settings.restoreExecution({ provider: 'grok' })

    preferences.activateCli('codex')

    settings.setModels(models)

    settings.restoreExecution({ provider: 'codex' })

    assert.equal(settings.effort.value, 'ultra')

    assert.equal(settings.fast.value, true)

    settings.restoreExecution({
      provider: 'codex',
      model: 'gpt-6.1-sol',
      effort: 'low',
      fast: false,
    })

    assert.equal(settings.effort.value, 'low')

    assert.equal(settings.fast.value, false)
  } finally {
    scope.stop()
  }
})
