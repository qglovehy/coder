import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { assistantSettings } from '../src/services/assistantSettings'
import { usePreferencesStore } from '../src/store/preferences'
import { storeStorage } from '../src/store/storage'
import { transport } from '../src/services/transport'
import {
  compactConversation,
  workspaceActions,
} from '../src/services/assistantWorkspace'

test('本地设置保存后核对存储，写失败恢复原值，切换账号停止写入', async (t) => {
  setActivePinia(createPinia())
  const prefs = usePreferencesStore()
  let active = true
  const adapter = assistantSettings({} as never, () => active)
  let stale = false

  t.mock.method(storeStorage, 'read', () =>
    stale ? '' : JSON.stringify(prefs.$state),
  )

  await adapter.saveSettings({ themeMode: 'light', themeColor: 'amber' })

  assert.match(await adapter.readSettings('appearance'), new RegExp('amber'))

  for (const color of ['coral', 'rose', 'olive', 'slate'] as const) {
    await adapter.saveSettings({ themeColor: color })

    assert.equal(prefs.themeColor, color)

    assert.match(await adapter.readSettings('appearance'), new RegExp(color))
  }

  await adapter.saveSettings({
    memory: false,
    prompts: false,
    conciseAnswerEnabled: true,
  })

  assert.equal(prefs.rightPanel.prompts, false)

  assert.equal(prefs.conciseAnswerEnabled, true)

  assert.equal(prefs.mixedAnswerEnabled, true)

  await assert.rejects(
    adapter.saveSettings({ emailAddress: 'bad' }),
    new RegExp('邮箱'),
  )

  t.mock.method(transport, 'request', async () => ({
    configured: true,
    defaultRecipient: 'a@example.org',
  }))

  await adapter.saveSettings({ emailEnabled: true })

  assert.equal(prefs.userSettings.emailAddress, 'a@example.org')

  assert.doesNotMatch(
    await adapter.readSettings('workspace'),
    new RegExp('example.org'),
  )

  stale = true

  await assert.rejects(
    adapter.saveSettings({ memory: true }),
    new RegExp('未找到'),
  )

  assert.equal(prefs.rightPanel.memory, false)

  active = false

  await assert.rejects(
    adapter.saveSettings({ memory: true }),
    new RegExp('切换'),
  )

  assert.equal(prefs.rightPanel.memory, false)
})

test('电脑设置经原接口保存并独立读回，不能将受理或失败算成功', async (t) => {
  setActivePinia(createPinia())
  const adapter = assistantSettings({} as never, () => true)
  const calls: string[] = []
  let state = { enabled: false, intervalSeconds: 5 }

  t.mock.method(
    transport,
    'request',
    async (action: string, body: typeof state) => {
      calls.push(action)

      if (action === 'device.setResourceMonitor') {
        state = body
      }

      if (action === 'device.desktopPetStatus') {
        return { available: false }
      }

      if (action === 'device.startupStatus') {
        return { busy: true }
      }

      return state
    },
  )

  await adapter.saveSettings({ resourceMonitor: true })

  assert.deepEqual(state, { enabled: true, intervalSeconds: 5 })

  assert.deepEqual(calls, [
    'device.resourceMonitorStatus',
    'device.setResourceMonitor',
    'device.resourceMonitorStatus',
  ])

  assert.match(await adapter.readSettings('resources'), new RegExp('开启'))

  await assert.rejects(
    adapter.saveSettings({ intervalSeconds: 0 }),
    new RegExp('间隔'),
  )

  await assert.rejects(
    adapter.saveSettings({ petEnabled: true }),
    new RegExp('不支持'),
  )

  await assert.rejects(
    adapter.saveSettings({ startup: true }),
    new RegExp('正在保存'),
  )

  await assert.rejects(
    adapter.saveSettings({ desktopMode: false }),
    new RegExp('未确认保存'),
  )

  await assert.rejects(
    adapter.saveSettings({ fingerprint: true }),
    new RegExp('不支持'),
  )
})

test('助手模型与默认智能体分别验证，设置页与会话操作调用对应入口', async (t) => {
  setActivePinia(createPinia())
  const prefs = usePreferencesStore()
  const state = { model: { id: '', effort: '', agentId: '' } }
  let name = '小R'
  const client = {
    state: { value: state },
    displayName: {
      /** 读取当前助手名称。 */
      get value() {
        return name
      },
    },
    models: { value: [{ id: 'cli:codex:m', label: 'm · Codex' }] },
    apply: async (input: {
      model: typeof state.model
      displayName: string
    }) => {
      state.model = input.model

      name = input.displayName || name

      return true
    },
  }
  const seen: string[] = []
  const adapter = assistantSettings(client as never, () => true, {
    open: (section) => seen.push(section),
    saveDefault: async (next) => next,
    phone: async (changes) => changes ?? { screenshot: false },
    reminders: () => {},
  })

  await adapter.saveSettings({
    displayName: '助手',
    assistantModel: 'cli:codex:m',
    assistantEffort: 'high',
    assistantAgent: 'AI全栈',
  })

  assert.match(await adapter.readSettings('assistant'), new RegExp('助手'))

  assert.equal(state.model.id, 'cli:codex:m')

  await assert.rejects(
    adapter.saveSettings({ assistantModel: 'missing' }),
    new RegExp('模型'),
  )

  await assert.rejects(
    adapter.saveSettings({ defaultAgent: 'missing' }),
    new RegExp('智能体'),
  )

  await adapter.saveSettings({ defaultAgent: 'AI全栈' })

  assert.match(await adapter.readSettings('agents'), new RegExp('AI全栈'))

  await adapter.saveSettings({ fingerprint: true })

  assert.match(await adapter.readSettings('phone'), new RegExp('关闭'))
  const actions = workspaceActions({
    ...adapter,
    active: () => true,
    start: async () => {},
    open: async () => {},
    add: () => {},
    progress: () => {},
    importedFile: () => undefined,
    status: () => '空闲',
    switchAgent: (agent) => agent || '',
    knowledge: async (enabled, assistant) => {
      assert.ok(enabled && assistant)
    },
    compact: async () => true,
    dispatch: async (_, thread) => {
      seen.push(thread!.id)
    },
    currentThread: { id: 't', projectId: 'p' } as never,
    currentProject: 'p',
  })

  t.mock.method(transport, 'request', async () => [{ id: 'p', name: '项目' }])

  await actions['settings.open']({ section: 'mail' })

  assert.match(
    await actions['settings.read']({ group: 'agents' }),
    new RegExp('AI全栈'),
  )

  await actions['settings.update']({ screenshot: true })

  await actions['thread.knowledge']({ enabled: true, target: 'assistant' })

  assert.equal(await actions['agent.switch']({ agent: 'AI全栈' }), 'AI全栈')

  assert.equal(await actions['thread.status']({}), '空闲')

  await actions['thread.send']({
    project: '当前',
    thread: '当前',
    text: '继续',
  })

  assert.deepEqual(seen, ['mail', 't'])

  assert.match(await actions['thread.compact']({}), new RegExp('已压缩'))

  assert.equal(prefs.promptCategories.activeId, 'ai-full-stack')
})

test('单独压缩须等待当前会话回执，错误和其他会话不能误报成功', async (t) => {
  let notify!: (msg: unknown) => void
  let removed = 0

  t.mock.method(transport, 'subscribe', (fn: typeof notify) => {
    notify = fn

    return () => removed++
  })
  const thread = { id: 't', turns: [] } as never
  const start = async () => {
    notify({ action: 'thread.compacted', payload: { threadId: 'other' } })

    return true
  }
  const run = () => compactConversation(thread, start, () => true)
  const failed = run()

  notify({ action: 'workspace.error', payload: { threadId: 't' } })

  await assert.rejects(failed, new RegExp('压缩未完成'))
  const ok = run()

  notify({ action: 'thread.compacted', payload: { threadId: 't' } })

  assert.ok(await ok)

  assert.equal(
    await compactConversation(
      thread,
      async () => false,
      () => true,
    ),
    false,
  )

  assert.equal(removed, 3)
})
