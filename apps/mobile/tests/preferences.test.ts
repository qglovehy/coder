import assert from 'node:assert/strict'
import test from 'node:test'
import { createSSRApp } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import {
  normalizePreferences,
  persistPreferences,
  preferencesStorageError,
} from '../src/plugins/persist'
import { usePreferencesStore } from '../src/store/preferences'
import { useThreadStore } from '../src/store/thread'
import { localizeSkill } from '../src/services/skillLabels'
import { useConnectionAddress } from '../src/composables/useConnectionAddress'
import { DEFAULT_CUSTOM_INSTRUCTIONS } from '../src/services/defaultInstructions'
import {
  fullStackPromptV42,
  fullStackPromptV46,
  legacyFullStackPrompt,
} from '@coder/protocol/legacyFullStackPrompt'
import { agentInstructionsLimit } from '@coder/protocol/settings'
const relayAddress = 'wss://relay.example.com/ws/saved-pc'

test('偏好持久化仅写一个 Pinia 配置，流式状态不写磁盘，恢复时校验宽度', () => {
  const storage = new Map<string, string>()
  let writes = 0
  let writeBlocked = false

  Object.assign(globalThis, {
    uni: {
      getStorageSync: (key: string) => storage.get(key),
      setStorageSync: (key: string, value: string) => {
        if (writeBlocked) {
          throw new Error('test storage unavailable')
        }

        writes++

        storage.set(key, value)
      },
    },
  })
  const pinia = createPinia()

  pinia.use(persistPreferences)

  createSSRApp({}).use(pinia)

  setActivePinia(pinia)
  const preferences = usePreferencesStore()

  assert.equal(preferences.mixedAnswerEnabled, true)

  assert.equal(preferences.conciseAnswerEnabled, false)

  assert.equal(preferences.completionNotificationsEnabled, true)

  assert.equal(preferences.knowledgeRetrievalConfirmed, false)

  preferences.knowledgeRetrievalConfirmed = true

  preferences.mixedAnswerEnabled = false

  preferences.conciseAnswerEnabled = true

  preferences.completionNotificationsEnabled = false

  preferences.richTextFormat = {
    modelId: 'cli:codex2:gpt-6.2-astra',
    effort: 'high',
    agentId: 'prompt-notes',
  }

  preferences.agentUrl = 'ws://192.168.1.10:8787'

  preferences.agentToken = 'remembered-test-token'

  writeBlocked = true

  assert.throws(() => preferences.setChatKnowledgeEnabled(true))

  assert.equal(preferences.chatKnowledgeScope, undefined)

  writeBlocked = false

  preferences.setChatKnowledgeEnabled(true)

  assert.equal(preferencesStorageError.value, '')

  preferences.sidebarWidths.expanded = 320

  preferences.sidebarCollapsed = true

  preferences.rightPanel = {
    memory: false,
    prompts: true,
    memoryCollapsed: true,
    promptsCollapsed: false,
  }

  preferences.userSettings = {
    customInstructions: '始终使用中文',
    emailEnabled: true,
    emailAddress: 'recipient@example.com',
  }

  preferences.setCompletedThread('finished', true)

  preferences.setThreadModelSettings('finished', {
    modelId: 'gpt-6.1-sol',
    effort: 'high',
    fast: true,
  })
  const savedWrites = writes
  const thread = useThreadStore()

  thread.error = '临时状态'

  assert.equal(writes, savedWrites)

  assert.equal(storage.size, 1)

  assert.equal(
    JSON.parse(storage.values().next().value!).sidebarWidths.expanded,
    320,
  )

  assert.equal(
    JSON.parse(storage.values().next().value!).agentToken,
    'remembered-test-token',
  )
  const [storageKey, saved] = storage.entries().next().value!
  const legacy = JSON.parse(saved)

  legacy.richTextFormat.requirements = '保留原句，按照主题整理'

  storage.set(storageKey, JSON.stringify(legacy))

  const restored = createPinia()

  restored.use(persistPreferences)

  createSSRApp({}).use(restored)

  setActivePinia(restored)

  assert.equal(usePreferencesStore().sidebarCollapsed, true)

  assert.equal(usePreferencesStore().mixedAnswerEnabled, false)

  assert.equal(usePreferencesStore().conciseAnswerEnabled, true)

  assert.equal(usePreferencesStore().completionNotificationsEnabled, false)

  assert.equal(usePreferencesStore().knowledgeRetrievalConfirmed, true)

  assert.deepEqual(usePreferencesStore().richTextFormat, {
    modelId: 'cli:codex2:gpt-6.2-astra',
    effort: 'high',
    agentId: 'prompt-notes',
  })

  assert.equal(usePreferencesStore().sidebarWidths.expanded, 320)

  assert.equal(usePreferencesStore().agentToken, 'remembered-test-token')

  assert.deepEqual(usePreferencesStore().rightPanel, {
    memory: false,
    prompts: true,
    memoryCollapsed: true,
    promptsCollapsed: false,
  })

  const restoredPreferences = usePreferencesStore()

  assert.equal(restoredPreferences.chatKnowledgeScope, 'all')

  restoredPreferences.agentUrl = relayAddress

  assert.equal(restoredPreferences.chatKnowledgeScope, undefined)

  restoredPreferences.setChatKnowledgeEnabled(false)

  assert.deepEqual(restoredPreferences.chatKnowledgeScope, [])

  restoredPreferences.agentUrl = 'ws://192.168.1.10:8787'

  assert.equal(restoredPreferences.chatKnowledgeScope, 'all')

  restoredPreferences.rightPanel.promptsCollapsed = true

  assert.deepEqual(JSON.parse(storage.values().next().value!).rightPanel, {
    memory: false,
    prompts: true,
    memoryCollapsed: true,
    promptsCollapsed: true,
  })

  assert.deepEqual(usePreferencesStore().userSettings, {
    customInstructions: '始终使用中文',
    emailEnabled: true,
    emailAddress: 'recipient@example.com',
  })

  assert.deepEqual(
    usePreferencesStore().completedThreads['ws://192.168.1.10:8787'],
    ['finished'],
  )

  assert.deepEqual(
    usePreferencesStore().threadModelSettings['ws://192.168.1.10:8787']
      .finished,
    { modelId: 'gpt-6.1-sol', effort: 'high', fast: true },
  )

  assert.equal(normalizePreferences({}).mixedAnswerEnabled, true)

  assert.equal(normalizePreferences({}).conciseAnswerEnabled, false)

  assert.equal(normalizePreferences({}).completionNotificationsEnabled, true)

  assert.equal(
    normalizePreferences({ completionNotificationsEnabled: 'false' })
      .completionNotificationsEnabled,
    true,
  )

  assert.equal(
    normalizePreferences({ conciseAnswerEnabled: 'true' }).conciseAnswerEnabled,
    false,
  )

  assert.equal(normalizePreferences({}).knowledgeRetrievalConfirmed, false)

  assert.equal(
    normalizePreferences({ knowledgeRetrievalConfirmed: 'true' })
      .knowledgeRetrievalConfirmed,
    false,
  )

  assert.deepEqual(normalizePreferences({}).userSettings, {
    customInstructions: DEFAULT_CUSTOM_INSTRUCTIONS,
    emailEnabled: false,
    emailAddress: '',
  })

  assert.equal(
    normalizePreferences({
      userSettings: {
        customInstructions: '字'.repeat(agentInstructionsLimit + 1),
        emailEnabled: 'true',
        emailAddress: '  recipient@example.com  ',
      },
    }).userSettings?.emailEnabled,
    false,
  )

  assert.equal(
    normalizePreferences({
      userSettings: {
        customInstructions: '字'.repeat(agentInstructionsLimit + 1),
      },
    }).userSettings?.customInstructions.length,
    agentInstructionsLimit,
  )

  assert.equal(
    normalizePreferences({ sidebarWidths: { medium: -1, expanded: Infinity } })
      .sidebarWidths?.medium,
    180,
  )

  assert.equal(
    normalizePreferences({ sidebarWidths: { medium: -1, expanded: Infinity } })
      .sidebarWidths?.expanded,
    256,
  )

  const addresses = useConnectionAddress()

  addresses.url.value = 'ws://192.168.1.20:8787'

  addresses.switchAddress()

  assert.equal(addresses.url.value, '')

  assert.equal(addresses.switchingLabel.value, '使用局域网地址')

  addresses.url.value = relayAddress

  addresses.rememberAddress()

  usePreferencesStore().agentUrl = addresses.url.value

  const reloaded = createPinia()

  reloaded.use(persistPreferences)

  createSSRApp({}).use(reloaded)

  setActivePinia(reloaded)
  const reopened = useConnectionAddress()

  assert.deepEqual(usePreferencesStore().chatKnowledgeScope, [])

  assert.equal(reopened.url.value, relayAddress)

  reopened.switchAddress()

  assert.equal(reopened.url.value, 'ws://192.168.1.20:8787')

  assert.equal(reopened.switchingLabel.value, '使用公网中转地址')

  reopened.switchAddress()

  assert.equal(reopened.url.value, relayAddress)

  assert.equal(storage.size, 1)

  assert.deepEqual(
    normalizePreferences({ connectionAddresses: null } as unknown)
      .connectionAddresses,
    { local: '', relay: '' },
  )
})

test('所有 CLI 共用默认全文及自定义提示词，旧空配置补全默认且不截断内容', () => {
  setActivePinia(createPinia())
  const preferences = usePreferencesStore()

  assert.ok(DEFAULT_CUSTOM_INSTRUCTIONS.length < agentInstructionsLimit)

  assert.ok(DEFAULT_CUSTOM_INSTRUCTIONS.startsWith('# 全栈开发与验收 V4.7\n'))

  assert.ok(DEFAULT_CUSTOM_INSTRUCTIONS.includes('避免顺带启动全量类型检查'))

  assert.ok(DEFAULT_CUSTOM_INSTRUCTIONS.includes('留意运行中的内存占用'))

  assert.ok(
    DEFAULT_CUSTOM_INSTRUCTIONS.includes(
      '测试、构建、类型检查及其子进程的合计内存占用必须控制在 12 GB 以下',
    ),
  )

  assert.ok(
    DEFAULT_CUSTOM_INSTRUCTIONS.includes(
      '仅在项目明确要求本次必须做全量类型检查，或用户明确要求时运行',
    ),
  )

  assert.ok(DEFAULT_CUSTOM_INSTRUCTIONS.includes('在目标尺寸对比截图'))

  assert.ok(
    DEFAULT_CUSTOM_INSTRUCTIONS.includes(
      '前后端业务代码行覆盖率分别以 80% 为目标',
    ),
  )

  assert.deepEqual(
    DEFAULT_CUSTOM_INSTRUCTIONS.match(new RegExp('^## .+$', 'gm')),
    [
      '## 先想清楚功能逻辑',
      '## 先从代码结构上减少出错机会',
      '## 让错误尽早暴露',
      '## 用证据验收完整流程',
      '## 交付',
    ],
  )

  assert.ok(DEFAULT_CUSTOM_INSTRUCTIONS.includes('默认独立完成。'))

  assert.ok(
    DEFAULT_CUSTOM_INSTRUCTIONS.includes(
      '完整构建、生产打包、部署和直接操作数据库须明确授权',
    ),
  )

  assert.ok(DEFAULT_CUSTOM_INSTRUCTIONS.endsWith('验收通过即停止扩展。'))

  for (const customInstructions of [
    legacyFullStackPrompt,
    legacyFullStackPrompt.replace(new RegExp('\\n', 'g'), '\r\n'),
    legacyFullStackPrompt + '补充',
    fullStackPromptV42,
    fullStackPromptV42.replace(new RegExp('\\n', 'g'), '\r\n'),
    fullStackPromptV42 + '补充',
    fullStackPromptV46,
    fullStackPromptV46.replace(new RegExp('\\n', 'g'), '\r\n'),
    fullStackPromptV46 + '补充',
  ]) {
    assert.equal(
      normalizePreferences({ userSettings: { customInstructions } })
        .userSettings?.customInstructions,
      customInstructions.endsWith('补充')
        ? customInstructions
        : DEFAULT_CUSTOM_INSTRUCTIONS,
    )
  }

  assert.equal(
    preferences.userSettings.customInstructions,
    DEFAULT_CUSTOM_INSTRUCTIONS,
  )

  for (const customInstructions of [undefined, '', '  \n  ']) {
    assert.equal(
      normalizePreferences({ userSettings: { customInstructions } })
        .userSettings?.customInstructions,
      DEFAULT_CUSTOM_INSTRUCTIONS,
    )
  }

  for (const provider of ['codex', 'codex2', 'codex3', 'deepseek'] as const) {
    preferences.activateCli(provider)

    assert.equal(
      preferences.userSettings.customInstructions,
      DEFAULT_CUSTOM_INSTRUCTIONS,
    )
  }

  preferences.userSettings.customInstructions =
    '所有 CLI 都使用这份自定义提示词'

  for (const provider of ['codex', 'codex2', 'codex3', 'deepseek'] as const) {
    preferences.activateCli(provider)

    assert.equal(
      preferences.userSettings.customInstructions,
      '所有 CLI 都使用这份自定义提示词',
    )
  }

  assert.equal(
    normalizePreferences(preferences.$state).userSettings?.customInstructions,
    '所有 CLI 都使用这份自定义提示词',
  )
})

test('偏好写入失败可被保存入口感知，恢复存储后清除失败状态', () => {
  let unavailable = true
  let saved = ''

  Object.assign(globalThis, {
    uni: {
      getStorageSync: () => '',
      setStorageSync: (_key: string, value: string) => {
        if (unavailable) {
          throw new Error('Quota exceeded')
        }

        saved = value
      },
    },
  })
  const pinia = createPinia()

  pinia.use(persistPreferences)

  createSSRApp({}).use(pinia)

  setActivePinia(pinia)
  const preferences = usePreferencesStore()
  const settings = {
    customInstructions: '使用中文',
    emailEnabled: false,
    emailAddress: '',
  }

  preferences.$patch({ userSettings: settings })

  assert.match(preferencesStorageError.value, new RegExp('暂未保存'))

  assert.equal(saved, '')

  unavailable = false

  preferences.$patch({ userSettings: settings })

  assert.equal(preferencesStorageError.value, '')

  assert.deepEqual(JSON.parse(saved).userSettings, settings)
})

test('保存的旧公网地址照常恢复，新连接及未保存的其他连接方式不提供默认地址', () => {
  setActivePinia(createPinia())

  usePreferencesStore().agentUrl = relayAddress
  const old = useConnectionAddress()

  assert.equal(old.url.value, relayAddress)

  old.switchAddress()

  assert.equal(old.url.value, '')

  setActivePinia(createPinia())
  const hosted = useConnectionAddress()

  assert.equal(hosted.url.value, '')

  hosted.switchAddress()

  hosted.switchAddress()

  assert.equal(hosted.url.value, '')
})

test('中文技能文案保留调用标识与路径，自定义中文说明不被替换', () => {
  const skill = {
    name: 'figma.figma-generate-design',
    displayName: 'Figma',
    description: 'Generate design',
    path: 'C:/skills/SKILL.md',
    enabled: true,
  }
  const localized = localizeSkill(skill)

  assert.equal(localized.displayName, '生成 Figma 页面')

  assert.equal(localized.path, skill.path)

  assert.equal(localized.name, skill.name)

  assert.equal(
    localizeSkill({
      ...skill,
      name: 'desktop-lock',
      displayName: 'desktop-lock',
    }).displayName,
    'desktop-lock',
    '未知技能直接展示已有名称，不添加重复的自定义技能前缀',
  )

  assert.equal(
    localizeSkill({
      ...skill,
      name: 'custom',
      displayName: '自定义',
      description: '中文说明',
    }).description,
    '中文说明',
  )
})
