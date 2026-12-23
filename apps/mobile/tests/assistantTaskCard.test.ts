import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AssistantTurn } from '@coder/protocol/assistant'
import { showAssistantFeatureCard } from '../src/services/assistantTaskCard'

const taskTurn = (args: Record<string, unknown> = {}) =>
  ({
    id: 'turn1',
    session: 'session1',
    text: '查一下资料',
    reply: '请核对以下操作，确认后才会执行。',
    startedAt: 1,
    model: { id: 'model1', effort: '' },
    feature: {
      status: 'pending',
      call: {
        id: 'project.task',
        args: { project: 'assistant-workspace', ...args },
      },
    },
  }) as AssistantTurn

test('简单任务自动派发时隐藏任务卡，多步骤或指定项目的任务照常显示', () => {
  const simple = taskTurn({ showTaskCard: false })

  assert.equal(showAssistantFeatureCard(simple), false)

  assert.equal(
    showAssistantFeatureCard(
      taskTurn({ showTaskCard: false, project: '现有项目' }),
    ),
    true,
  )

  simple.feature!.sequence = [simple.feature!.call, simple.feature!.call]

  assert.equal(showAssistantFeatureCard(simple), true)
})

test('只读或修改本机文件可隐藏任务卡，敏感操作保留卡片', () => {
  const turn = taskTurn({ showTaskCard: false })

  for (const message of [
    '读取桌面的待办.txt',
    '把待办.txt 里的会议时间改为三点',
  ]) {
    turn.text = message

    assert.equal(showAssistantFeatureCard(turn), false)
  }

  for (const message of [
    '删除待办.txt',
    '覆盖待办.txt',
    '改完待办.txt 后发给客户',
  ]) {
    turn.text = message

    assert.equal(showAssistantFeatureCard(turn), true)
  }

  const external = taskTurn({ showTaskCard: false, task: '读取后发给客户' })

  assert.equal(showAssistantFeatureCard(external), true)
})

test('天气查询仅注明发布时间时隐藏任务卡，真正发布仍需确认', () => {
  const turn = taskTurn({
    goal: '查询沈阳市今日天气',
    task: '只读搜索天气，核实来源并注明数据来源链接和发布时间。',
    showTaskCard: false,
  })

  turn.text = '沈阳市今日天气'

  assert.equal(showAssistantFeatureCard(turn), false)

  turn.feature!.status = 'running'

  assert.equal(showAssistantFeatureCard(turn), false)

  const publish = taskTurn({
    task: '将天气发布到网站',
    showTaskCard: false,
    confirm: true,
  })

  assert.equal(showAssistantFeatureCard(publish), true)
})

test('智能体选择显示、需要确认或失败时显示任务卡', () => {
  assert.equal(showAssistantFeatureCard(taskTurn({ showTaskCard: true })), true)

  assert.equal(
    showAssistantFeatureCard(taskTurn({ confirm: true, showTaskCard: false })),
    true,
  )

  const failed = taskTurn({ showTaskCard: false })

  failed.feature!.status = 'failed'

  assert.equal(showAssistantFeatureCard(failed), true)
})

test('未指定卡片选择的待处理任务保留确认入口', () => {
  assert.equal(showAssistantFeatureCard(taskTurn()), true)
})

test('自动创建只显示进度，工具授权、失败和显式确认仍有操作入口', () => {
  for (const id of ['agent.create', 'skill.create']) {
    const turn = taskTurn()

    turn.feature!.call = { id, args: { name: 'report' } }

    turn.feature!.status = 'running'

    assert.equal(showAssistantFeatureCard(turn), false)

    turn.feature!.status = 'completed'

    assert.equal(showAssistantFeatureCard(turn), false)
  }
  const tool = taskTurn({
    toolDraft: true,
    goal: '资料查询工具',
    showTaskCard: true,
  })

  assert.equal(showAssistantFeatureCard(tool), false)

  tool.feature!.status = 'running'

  tool.feature!.task = { block: 'toolAuthorization' }

  assert.equal(showAssistantFeatureCard(tool), true)

  assert.equal(
    showAssistantFeatureCard(
      taskTurn({ toolDraft: true, goal: '资料查询工具', confirm: true }),
    ),
    true,
  )

  tool.feature!.task = {}

  tool.feature!.status = 'failed'

  assert.equal(showAssistantFeatureCard(tool), true)
})
