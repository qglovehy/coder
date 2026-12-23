import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { apiCliTypes } from '@coder/protocol/apiConnections'
import { mixedAnswerVersion } from '@coder/protocol/mixedAnswer'
import { usePreferencesStore } from '../src/store/preferences'
import { transport } from '../src/services/transport'
import { createThread, resumeThread } from '../src/services/project'
import { startTurn, steerTurn } from '../src/services/turn'
import { DEFAULT_CUSTOM_INSTRUCTIONS } from '../src/services/defaultInstructions'
import type { CliProvider } from '../src/services/cliProfiles'
import {
  fullStackPromptId,
  normalizePromptCategories,
} from '../src/services/promptCategories'
import { normalizePreferences } from '../src/store/preferencesPersistence'
import { agentInstructionsLimit } from '@coder/protocol/settings'
import { fullStackPromptDescription } from '@coder/protocol/promptLibrary'
import { mergeLegacyPrompts } from '../src/composables/useSharedPromptLibrary'

test('AI全栈自带描述，可以修改或清空', () => {
  const [builtIn] = normalizePromptCategories(undefined).categories

  assert.match(builtIn.description ?? '', new RegExp('前后端'))

  for (const description of ['维护内部系统', '']) {
    const saved = normalizePromptCategories({
      categories: [{ ...builtIn, description }],
    })

    assert.equal(saved.categories[0].description, description)
  }
})

test('两端原有智能体合并后保留不同提示词，重复迁移不会产生副本', () => {
  const original = normalizePromptCategories({
    activeId: 'prompt-notes',
    categories: [
      {
        id: fullStackPromptId,
        name: 'AI全栈',
        instructions: '电脑原有默认提示',
      },
      { id: 'prompt-notes', name: '复盘', instructions: '电脑提示' },
    ],
  })
  const local = normalizePromptCategories({
    activeId: 'prompt-notes',
    categories: [
      {
        id: fullStackPromptId,
        name: 'AI全栈',
        instructions: '手机原有默认提示',
      },
      { id: 'prompt-notes', name: '复盘', instructions: '手机提示' },
      { id: 'prompt-study', name: '课程', instructions: '归纳例子' },
    ],
  })
  const merged = mergeLegacyPrompts(original, local)

  assert.equal(merged.activeId, 'prompt-notes')

  assert.equal(merged.categories.length, 5)

  assert.ok(merged.categories.some(({ id }) => id === 'prompt-study'))

  assert.ok(
    merged.categories.some(({ instructions }) => instructions === '手机提示'),
  )

  assert.deepEqual(mergeLegacyPrompts(merged, local), merged)
})

const providers: CliProvider[] = [
  'codex',
  'codex2',
  'codex3',
  'codex3',
  'deepseek',
  ...apiCliTypes.map(
    (_type, index) => ('api-' + String(index).padStart(32, '0')) as CliProvider,
  ),
]

for (const provider of providers) {
  test(
    provider + ' 新建、恢复与下一轮提交携带完整的同一份通用提示词',
    async (context) => {
      setActivePinia(createPinia())
      const preferences = usePreferencesStore()

      preferences.activateCli(provider)
      const calls: { action: string; instructions: string }[] = []

      context.mock.method(
        transport,
        'request',
        async (action: string, payload: unknown) => {
          calls.push({
            action,
            instructions: (
              payload as { settings: { customInstructions: string } }
            ).settings.customInstructions,
          })

          return {}
        },
      )

      await createThread('project')

      await resumeThread('project', 'thread')

      await startTurn({
        projectId: 'project',
        threadId: 'thread',
        text: '第一轮',
      })

      assert.deepEqual(
        calls.map((entry) => entry.action),
        ['thread.start', 'thread.resume', 'turn.start'],
      )

      assert.ok(
        calls.every(
          (entry) => entry.instructions === DEFAULT_CUSTOM_INSTRUCTIONS,
        ),
      )

      preferences.userSettings.customInstructions =
        '更新后的通用提示词\n' + '完整保留'.repeat(1800)

      await startTurn({
        projectId: 'project',
        threadId: 'thread',
        text: '下一轮',
        model: 'other-model',
      })

      assert.equal(
        calls[3].instructions,
        preferences.userSettings.customInstructions,
      )

      preferences.activateCli(provider === 'codex' ? 'codex2' : 'codex')

      await startTurn({
        projectId: 'project',
        threadId: 'thread',
        text: '切换接入',
      })

      assert.equal(calls[4].instructions, calls[3].instructions)
    },
  )
}

test('会话切换提示词后立即发送，隔离其他会话并恢复已保存的选择', async (context) => {
  setActivePinia(createPinia())
  const preferences = usePreferencesStore()
  const requests: { action: string; payload: Record<string, unknown> }[] = []

  preferences.agentUrl = 'ws://localhost:8787'

  preferences.unifiedWorkspace = true

  preferences.promptCategories = normalizePromptCategories({
    activeId: fullStackPromptId,
    categories: [
      { id: 'prompt-review', name: '代码审查', instructions: '先列缺陷。' },
      { id: 'prompt-copy', name: '文案', instructions: '先写摘要。' },
    ],
  })

  context.mock.method(
    transport,
    'request',
    async (action: string, payload: Record<string, unknown>) => {
      requests.push({ action, payload })

      return {}
    },
  )

  const question = { projectId: 'project', threadId: 'one', text: '请检查' }

  preferences.setThreadPromptCategory('one', 'prompt-review')
  const first = startTurn(question)

  preferences.setThreadPromptCategory('one', 'prompt-copy')
  const second = startTurn(question)

  await Promise.all([first, second])

  await resumeThread('project', 'one')

  await startTurn({ ...question, threadId: 'two' })

  assert.deepEqual(
    requests.map(
      ({ payload }) =>
        (payload.settings as { customInstructions: string }).customInstructions,
    ),
    ['先列缺陷。', '先写摘要。', '先写摘要。', DEFAULT_CUSTOM_INSTRUCTIONS],
  )

  assert.deepEqual(requests[1].payload, {
    ...question,
    presentationVersion: mixedAnswerVersion,
    settings: {
      ...preferences.userSettings,
      customInstructions: '先写摘要。',
      agentId: 'prompt-copy',
    },
  })
  const saved = normalizePreferences(
    JSON.parse(JSON.stringify(preferences.$state)),
  )

  setActivePinia(createPinia())
  const restored = usePreferencesStore()

  restored.$patch(saved)

  restored.unifiedWorkspace = true

  restored.activateCli('claude')

  assert.equal(restored.threadPromptCategory('one'), 'prompt-copy')

  assert.equal(restored.settingsForThread('one').agentId, 'prompt-copy')

  assert.equal(
    restored.settingsForThread('one').customInstructions,
    '先写摘要。',
  )

  restored.setThreadPromptCategory('one', '')

  assert.equal(
    restored.settingsForThread('one').customInstructions,
    DEFAULT_CUSTOM_INSTRUCTIONS,
  )
})

test('追加提问跟随混排开关', async (context) => {
  setActivePinia(createPinia())
  const preferences = usePreferencesStore()
  const versions: unknown[] = []

  context.mock.method(
    transport,
    'request',
    async (_action: string, payload: Record<string, unknown>) => {
      versions.push(payload.presentationVersion)

      return { turnId: 'turn' }
    },
  )

  for (const enabled of [true, false]) {
    preferences.mixedAnswerEnabled = enabled

    await steerTurn({
      projectId: 'p',
      threadId: 't',
      expectedTurnId: 'turn',
      text: '继续',
    })
  }

  assert.deepEqual(versions, [mixedAnswerVersion, undefined])
})

test('升级时保留已有通用提示词，已删除的分类会话跟随默认', () => {
  const legacy = normalizePreferences({
    userSettings: { customInstructions: '原来保存的正文' },
  })

  assert.equal(legacy.promptCategories?.activeId, fullStackPromptId)

  assert.deepEqual(legacy.promptCategories?.categories, [
    {
      id: fullStackPromptId,
      name: 'AI全栈',
      instructions: '原来保存的正文',
      description: fullStackPromptDescription,
    },
  ])

  const saved = normalizePreferences({
    ...legacy,
    threadPromptCategories: {
      'ws://localhost': { one: 'prompt-deleted', two: fullStackPromptId },
    },
  })

  assert.deepEqual(saved.threadPromptCategories, {
    'ws://localhost': { two: fullStackPromptId },
  })
})

test('自定义智能体提示词可保存和恢复到统一上限', () => {
  const instructions = '学'.repeat(agentInstructionsLimit)
  const library = normalizePromptCategories({
    activeId: 'prompt-english',
    categories: [
      {
        id: 'prompt-english',
        name: '学英语',
        instructions: instructions + '溢出',
      },
    ],
  })
  const restored = normalizePreferences({ promptCategories: library })

  assert.equal(
    restored.promptCategories?.categories.at(-1)?.instructions,
    instructions,
  )

  assert.equal(restored.userSettings?.customInstructions, instructions)
})
