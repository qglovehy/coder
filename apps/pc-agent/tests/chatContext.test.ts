import assert from 'node:assert/strict'
import test from 'node:test'
import {
  effectiveInstructions,
  projectContext,
  userSettings,
} from '../src/services/UserSettings'
import { workspaceHandoff } from '../src/services/WorkspaceHandoff'
import type { RemoteConversation } from '@coder/protocol/remote'

test('独立聊天明确没有项目，缺少目标时先询问，保留用户偏好和电脑操作', () => {
  const settings = userSettings({
    customInstructions: '使用中文',
    browserContext: '当前聊天的浏览器',
  })
  const instructions = effectiveInstructions(settings, 'general-chat')

  assert.match(instructions, new RegExp('独立聊天，没有绑定任何代码项目'))

  assert.match(
    instructions,
    new RegExp('不继承其他会话、最近打开的项目、代理启动目录'),
  )

  assert.match(
    instructions,
    new RegExp('不通过扫描其他项目、项目配置或历史会话来猜测目标'),
  )

  assert.match(instructions, new RegExp('先询问要操作的项目或目录'))

  assert.match(
    instructions,
    new RegExp('用户在本聊天明确指定目标后，按其指定范围执行'),
  )

  assert.match(instructions, new RegExp('已授权的电脑操作照常'))

  assert.ok(instructions.startsWith('使用中文\n\n'))

  assert.doesNotMatch(instructions, new RegExp('当前聊天的浏览器'))
})

test('统一聊天经原生项目映射后保留边界，后续轮次不重复注入，项目会话不受影响', () => {
  const context = projectContext('general-chat', '同一聊天的接力资料')
  const settings = userSettings({ workspaceContext: context })

  assert.equal(effectiveInstructions(settings, 'native-project-id'), context)

  assert.equal(effectiveInstructions(settings, 'general-chat'), context)

  assert.equal(projectContext('general-chat', context), context)

  assert.ok(context.endsWith('同一聊天的接力资料'))

  assert.equal(
    effectiveInstructions(
      userSettings({
        customInstructions: '项目规则',
        workspaceContext: '接力',
      }),
      'repository',
    ),
    '项目规则\n\n接力',
  )

  assert.equal(effectiveInstructions(userSettings(undefined)), '')
})

test('独立聊天切换模型时只交接自身历史，不把聊天工作目录描述为代码项目', () => {
  const chat: RemoteConversation = {
    id: 'chat',
    projectId: 'general-chat',
    name: '普通聊天',
    updatedAt: 0,
    turns: [
      {
        id: 'turn',
        status: 'completed',
        items: [{ id: 'message', type: 'userMessage', text: '当前聊天的问题' }],
      },
    ],
  }
  const handoff = workspaceHandoff(chat)

  assert.match(handoff, new RegExp('同一独立聊天.*未绑定代码项目'))

  assert.match(handoff, new RegExp('当前聊天的问题'))

  assert.doesNotMatch(handoff, new RegExp('同一项目|文件以当前工作目录'))

  assert.match(
    workspaceHandoff({ ...chat, projectId: 'repository' }),
    new RegExp('同一项目'),
  )
})
