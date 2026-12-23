import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setImmediate as settle } from 'node:timers/promises'
import { AssistantTeam, type TaskProgress } from '../src/services/AssistantTeam'
import { AssistantSkills } from '../src/services/AssistantSkills'
import { SkillManagement } from '../src/services/SkillManagement'
import {
  assistantReceipt,
  reviewAssistantDirection,
  reviewAssistantResult,
} from '../src/services/AssistantReview'
import {
  featuresFor,
  proposeFeature,
  updateFeature,
} from '../src/services/AssistantFeatures'
import { PersonalAssistant } from '../src/services/PersonalAssistant'
import { PromptLibrary } from '../src/services/PromptLibrary'
import { KnowledgeModels } from '../src/services/KnowledgeModels'
import { workspaceDirectoriesVersion } from '../../../packages/feature-catalog/src/workspace'
import type {
  AssistantOperation,
  AssistantTurn,
} from '@coder/protocol/assistant'
import type {
  RemoteConversation,
  RemoteExecution,
  RemoteTurn,
} from '@coder/protocol/remote'

const workspace = {
  version: 4,
  context: 'context01',
  projectId: 'p',
  threadId: 'thread',
}
const base = (): AssistantTurn => ({
  text: '检查问题',
  session: 'session01',
  id: 'request01',
  workspace: { ...workspace },
  startedAt: Date.now(),
  completedAt: Date.now(),
  model: { id: 'cli:codex:primary', effort: '' },
})
const request = {
  kind: 'feature',
  target: 'request01',
  context: 'context01',
  status: 'running',
  projectId: 'p',
  threadId: 'thread',
  automatic: true,
} as const
const job = {
  id: 'project.task',
  args: {
    thread: '当前',
    goal: '检查页面',
    task: '分析故障',
    acceptance: '验证通过',
    agent: 'AI全栈',
  },
}
const alternate = {
  provider: 'codex2',
  model: 'primary',
  effort: 'low',
  id: 'cli:codex2:primary',
} as const
const report =
  '结果通过\n【排障经验】现象：卡顿\n原因：重复计算\n解决：缓存\n验证：复测通过\n【本步完成】'

/** 创建隔离的测试环境。
 * @param options 测试场景选项。
 */
function fixture(
  options: {
    reject?: boolean
    noBackup?: boolean
    full?: boolean
    busy?: boolean
    writeFail?: boolean
    review?: ConstructorParameters<typeof AssistantTeam>[6]
    reviewProjectResults?: boolean
    skills?: AssistantSkills
    checkDirection?: ConstructorParameters<typeof AssistantTeam>[8]
    knowledgeScope?: RemoteConversation['knowledgeScope']
  } = {},
) {
  const path = join(process.env.CODER_CONFIG_DIR!, randomUUID())
  const library = new PromptLibrary(path)
  const turns: RemoteTurn[] = [{ id: 'old', status: 'completed', items: [] }]
  const execution: RemoteExecution = { provider: 'codex', model: 'primary' }
  const record = {
    turns,
    id: 'thread',
    name: '已有会话',
    projectId: 'p',
    execution,
    executionRevision: 1,
    knowledgeScope: options.knowledgeScope,
    context: options.full ? { usedTokens: 85, contextWindow: 100 } : undefined,
  }
  const actions: string[] = []
  const interrupted: { threadId?: string; turnId?: string }[] = []
  const dispatched: {
    threadId?: string
    text?: string
    settings?: { agentId: string; customInstructions: string }
  }[] = []
  const scopes: unknown[] = []
  const notes: unknown[] = []
  const guided: {
    threadId?: string
    expectedTurnId?: string
    text?: string
  }[] = []
  const progress: TaskProgress[] = []
  const receiptSummaries: string[] = []
  const workspaceService = {
    registry: { list: () => [{ id: 'p', name: '项目', path: '/test' }] },
    history: { conversations: new Map([['thread', record]]) },
    handle: async (
      _: unknown,
      action: string,
      input: {
        execution: RemoteExecution
        scope: RemoteConversation['knowledgeScope']
        threadId?: string
        turnId?: string
        expectedTurnId?: string
        text?: string
      },
    ) => {
      actions.push(action)
      switch (action) {
        case 'thread.resume':
          return { thread: record, compacting: options.busy }
        case 'thread.knowledgeScope':
          scopes.push(input.scope)

          record.knowledgeScope = input.scope

          return { knowledgeScope: input.scope }
        case 'skill.list':
          return { skills: [], errors: [] }
        case 'thread.capabilities':
          return { capabilities: ['thread.compact'] }
        case 'thread.compact':
          return {}
        case 'turn.interrupt':
          interrupted.push(input)

          return {}
        case 'turn.steer':
          guided.push(input)

          return { turnId: input.expectedTurnId }
        case 'thread.execution':
          if (options.reject) {
            throw new Error('登录已过期')
          }

          record.execution = input.execution

          record.executionRevision++

          return record
        case 'turn.start': {
          dispatched.push(input)
          const turn = {
            id: 't' + turns.length,
            status: 'inProgress',
            items: [],
          }

          turns.push(turn)

          return turn
        }
        default:
          throw new Error('未预期操作' + action)
      }
    },
  }
  const team = new AssistantTeam(
    workspaceService as never,
    library,
    () => {},
    () => true,
    () => (options.noBackup ? [] : [alternate]),
    {
      handle: (action: string, payload: unknown) => {
        assert.equal(action, 'knowledge.createNote')

        notes.push(payload)

        return options.writeFail ? {} : { id: 'saved' }
      },
    } as never,
    options.review,
    options.skills,
    options.checkDirection,
    undefined,
    undefined,
    options.reviewProjectResults,
  )
  const start = (
    plan: Record<string, unknown> = { feature: job },
    checkpoint?: TaskProgress['checkpoint'],
    automatic = true,
  ) => {
    const item = base()

    Object.assign(item, proposeFeature(plan, item, team.agents()))

    updateFeature([item], { ...request, automatic })

    if (checkpoint) {
      item.feature!.task!.checkpoint = checkpoint
    }

    return team.run(
      item,
      'p',
      execution,
      (event) => progress.push(event),
      new AbortController().signal,
      !!checkpoint,
      (text) => receiptSummaries.push(text),
    )
  }
  const finish = (status: string, error?: string, text = report) => {
    const turn = turns.at(-1)!

    Object.assign(turn, {
      status,
      error,
      items: [{ id: 'answer', type: 'agentMessage', text }],
    })

    team.event('turn.completed', { turn }, record.id)
  }

  return {
    team,
    start,
    finish,
    turns,
    actions,
    interrupted,
    dispatched,
    guided,
    scopes,
    notes,
    progress,
    receiptSummaries,
    path,
    record,
  }
}

test('规划结束后，小R仍可停止尚未完成的项目目录查找', async (t) => {
  const f = fixture()
  const location = 'D盘 Project 503'
  let lookupSignal: AbortSignal | undefined

  t.mock.method(f.team, 'projectDirectories', async (_: string, signal: AbortSignal) => {
    lookupSignal = signal

    await new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => resolve(), { once: true })
    })

    return [{ name: '503-demo', path: 'D:\\Project\\503-demo' }]
  })
  const service = new PersonalAssistant(
    f.path + '-lookup',
    {
      list: () => [{ id: 'cli:codex:primary', label: '测试模型', efforts: [] }],
      complete: async () =>
        JSON.stringify({ feature: { id: 'project.register', args: { location } } }),
    },
    () => {},
    undefined,
    undefined,
    undefined,
    f.team,
  )

  t.after(() => service.close())
  const session = 'session01'
  const sent = service.apply({
    kind: 'send',
    session,
    requestId: randomUUID(),
    revision: service.state().revision,
    text: location + ' 写到项目列表',
    workspace: { version: workspaceDirectoriesVersion, context: 'context01' },
    fallback: base().model,
  })
  const target = sent.turns[0].id

  await settle()

  const searching = service.state(session)

  assert.ok(lookupSignal)

  assert.equal(searching.guidingTurnId, undefined)

  assert.equal(searching.stoppableTurnId, target)

  service.apply({
    kind: 'stop',
    session,
    target,
    requestId: randomUUID(),
    revision: searching.revision,
  })

  await settle()

  assert.equal(lookupSignal.aborted, true)

  assert.equal(service.state(session).turns[0].reply, '已停止')

  assert.equal(service.state(session).stoppableTurnId, undefined)
})

test('从小R停止已派发的项目任务，等待原轮次终态并保留恢复位置', async (t) => {
  const f = fixture()
  const service = new PersonalAssistant(
    f.path + '-stop',
    {
      list: () => [{ id: 'cli:codex:primary', label: '测试模型', efforts: [] }],
      complete: async () => JSON.stringify({ feature: job }),
    },
    () => {},
    undefined,
    undefined,
    undefined,
    f.team,
  )

  t.after(() => service.close())

  const session = 'session01'
  const state = () => service.state(session)
  const apply = (operation: AssistantOperation, revision = state().revision) =>
    service.apply({ ...operation, revision, requestId: randomUUID() }, 'codex')

  const sent = apply({
    kind: 'send',
    text: '检查页面',
    session,
    workspace,
    fallback: base().model,
  })
  const target = sent.turns[0].id

  assert.equal(state().stoppableTurnId, target)

  await settle()

  apply({ ...request, target, modelProvider: 'codex', model: 'primary' })

  await settle()

  const turnId = f.turns.at(-1)!.id
  const running = state()

  assert.equal(running.stoppableTurnId, target)

  assert.equal(running.guidingTurnId, undefined)

  assert.equal(f.turns.at(-1)?.status, 'inProgress')

  const stop = { kind: 'stop', session, target } as const

  assert.throws(
    () => apply({ ...stop, session: 'other-session' }),
    new RegExp('无法停止'),
  )

  apply({ kind: 'model', displayName: '小R', model: { id: '', effort: '' } })

  apply(stop, running.revision)

  await settle()

  assert.equal(state().stoppingTurnId, target)

  assert.equal(state().turns[0].feature?.status, 'running')

  assert.deepEqual(
    f.interrupted.map(({ threadId, turnId }) => ({ threadId, turnId })),
    [{ threadId: 'thread', turnId }],
  )

  f.finish('interrupted')

  await new Promise<void>((resolve, reject) => {
    const deadline = Date.now() + 3000
    const poll = () => {
      if (state().turns[0].feature?.status === 'failed') {
        resolve()
      } else if (Date.now() >= deadline) {
        reject(new Error('项目任务没有保存停止状态'))
      } else {
        setTimeout(poll, 20)
      }
    }

    poll()
  })

  assert.equal(state().stoppableTurnId, undefined)

  assert.equal(state().stoppingTurnId, undefined)

  assert.equal(state().turns[0].feature?.task?.block, 'stopped')

  assert.equal(state().turns[0].feature?.task?.checkpoint?.turnId, turnId)

  assert.equal(f.dispatched.length, 1)
})

test('回执分析使用脱敏后的说明和工具结果，拒绝无效的纠偏结论', async () => {
  const input = {
    assignment: '复现页面问题',
    receipts: [
      assistantReceipt({
        id: 'tool',
        type: 'commandExecution',
        status: 'failed',
        text: '检查没有完成\npassword=fixture-private-value',
      }),
      assistantReceipt({
        id: 'reasoning',
        type: 'reasoning',
        text: '内部分析',
      }),
    ],
  }

  assert.deepEqual(
    await reviewAssistantDirection(input, async (_, data) => {
      assert.match(data, new RegExp('检查没有完成'))

      assert.doesNotMatch(data, new RegExp('fixture-private-value|内部分析'))

      return '{"guidance":"","progress":"页面检查尚未完成。"}'
    }),
    { guidance: '', progress: '页面检查尚未完成。' },
  )

  await assert.rejects(
    reviewAssistantDirection(input, async () => '{"guidance":true}'),
    new RegExp('没有得到可用的方向判断'),
  )
})

test('用小R普通聊天补充正在执行的任务，原文只发给当时的任务轮次', async (t) => {
  const f = fixture()
  const target = 'original-task'
  const original = '检查页面为什么卡顿'
  const guidance = '先看切换页面时有没有重复请求'
  const plan = { taskGuidance: { target, confirm: false } }
  let reply: unknown = { feature: job }
  let input: Record<string, unknown> = {}
  let finishPlan!: () => void
  const waitForFinish = new Promise<void>((resolve) => {
    finishPlan = resolve
  })
  const service = new PersonalAssistant(
    f.path + '-assistant',
    {
      list: () => [{ id: 'cli:codex:primary', label: '测试模型', efforts: [] }],
      complete: async (_, _instruction, raw) => {
        input = JSON.parse(raw)
        const result = reply

        if (input.message === '顺便看一下缓存') {
          await waitForFinish
        }

        return JSON.stringify(result)
      },
    },
    () => {},
    undefined,
    undefined,
    undefined,
    f.team,
  )

  t.after(() => service.close())
  const apply = (
    operation: AssistantOperation,
    requestId = randomUUID() as string,
  ) =>
    service.apply(
      { ...operation, requestId, revision: service.state().revision },
      'codex',
    )
  const send = (text: string, session = 'session01', id?: string) =>
    apply(
      { kind: 'send', text, session, workspace, fallback: base().model },
      id,
    )
  const lastReply = () => service.state().turns.at(-1)?.reply

  send(original, 'session01', target)

  await settle()

  apply({ ...request, target, modelProvider: 'codex', model: 'primary' })

  await settle()

  const turn = f.turns.at(-1)!

  assert.equal(turn.status, 'inProgress')

  reply = plan

  send(guidance)

  await settle()

  assert.match(JSON.stringify(input), new RegExp(target))

  assert.equal(input.message, guidance)

  assert.equal(f.guided.length, 1)

  assert.equal(f.guided[0].threadId, 'thread')

  assert.equal(f.guided[0].expectedTurnId, turn.id)

  assert.ok(f.guided[0].text?.endsWith(guidance))

  assert.match(lastReply() ?? '', new RegExp('已发给.*已有会话'))

  reply = { answer: '等于 4。' }

  send('2 加 2 等于多少？')

  await settle()

  assert.equal(lastReply(), '等于 4。')

  assert.equal(f.guided.length, 1)

  reply = { taskGuidance: { target, confirm: true } }

  send('把备份删除')

  await settle()

  assert.match(lastReply() ?? '', new RegExp('确认'))

  assert.equal(f.guided.length, 1)

  reply = plan

  send(guidance, 'other-session')

  await settle()

  assert.equal(f.guided.length, 1)

  assert.match(lastReply() ?? '', new RegExp('找不到'))

  f.team.event(
    'approval.request',
    { turnId: turn.id, id: 'approval', description: '等待确认' },
    'thread',
  )

  send('先看请求记录')

  await settle()

  assert.match(lastReply() ?? '', new RegExp('暂时不能接收'))

  assert.equal(f.guided.length, 1)

  f.team.event(
    'approval.resolved',
    { turnId: turn.id, id: 'approval' },
    'thread',
  )

  send('顺便看一下缓存')

  await settle()

  f.finish('completed')

  // 模型响应前，同一个执行会话已经开始另一轮。
  f.turns.push({ id: 'another-turn', status: 'inProgress', items: [] })

  finishPlan()

  await settle()

  assert.match(lastReply() ?? '', new RegExp('已结束|已变化'))

  assert.equal(f.guided.length, 1)

  assert.equal(f.dispatched.length, 1)
})

test('CLI 主动回报情况，明确偏离才引导原轮，审批和终态使旧判断失效', async () => {
  const receipts: string[] = []
  let resolveBlocked!: (guidance: string) => void
  let resolveLate!: (guidance: string) => void
  const blocked = new Promise<string>((resolve) => {
    resolveBlocked = resolve
  })
  const late = new Promise<string>((resolve) => {
    resolveLate = resolve
  })
  let closing: AbortSignal | undefined
  const f = fixture({
    checkDirection: async (_, input, signal) => {
      receipts.push(...input.receipts.map(({ text }) => text))
      const latest = input.receipts.at(-1)?.text

      if (latest === '准备转做别的功能') {
        return { guidance: '先继续检查原来的页面问题。' }
      }

      if (latest === '等待审批前的回报') {
        return { guidance: await blocked }
      }

      if (latest === '接近完成时的回报') {
        closing = signal

        return { guidance: await late }
      }

      return { guidance: '' }
    },
  })
  const task = f.start()

  await settle()
  const turnId = f.turns.at(-1)!.id
  const reportItem = (
    id: string,
    text: string,
    type = 'agentMessage',
    turn = turnId,
  ) =>
    f.team.event(
      'turn.item',
      { turnId: turn, item: { id, type, text, status: 'completed' } },
      'thread',
    )

  assert.deepEqual(receipts, [])

  reportItem('other', '别的任务回报', 'agentMessage', 'unrelated')

  reportItem('progress', '正在复现原问题')

  reportItem('progress', '正在复现原问题')

  reportItem('tool', '命令已返回', 'commandExecution')

  await settle()

  assert.deepEqual(receipts, ['正在复现原问题', '命令已返回'])

  assert.equal(f.guided.length, 0)

  reportItem('off-course', '准备转做别的功能')

  await settle()

  assert.equal(f.guided.length, 1)

  assert.equal(f.guided[0].threadId, 'thread')

  assert.equal(f.guided[0].expectedTurnId, turnId)

  assert.match(f.guided[0].text ?? '', new RegExp('继续检查原来的页面问题'))

  reportItem('before-approval', '等待审批前的回报')

  f.team.event(
    'approval.request',
    { turnId, id: 'approval', description: '等待确认页面检查' },
    'thread',
  )

  resolveBlocked('这条旧引导不应发送')

  await settle()

  assert.equal(f.guided.length, 1)

  assert.equal(f.progress.at(-1)?.block, 'approval')

  assert.match(f.progress.at(-1)?.reply ?? '', new RegExp('等待审批'))

  f.team.event('approval.resolved', { turnId, id: 'approval' }, 'thread')

  reportItem('before-end', '接近完成时的回报')

  await settle()

  assert.equal(closing?.aborted, false)

  f.finish('completed')

  await task

  assert.equal(closing?.aborted, true)

  resolveLate('已经结束后不发送')

  await settle()

  assert.equal(f.guided.length, 1)

  assert.equal(f.dispatched.length, 1)

  assert.equal(f.progress.at(-1)?.status, 'completed')
})

test('ACP 增量进展在下一条工具回执到来后汇总，原文和思考不进入小R回执', async () => {
  const f = fixture({
    checkDirection: async (_, input) => {
      assert.ok(
        input.receipts.some(
          ({ text }) => text === 'CLI 原文字串：页面已写好，准备跑测试',
        ),
      )

      assert.ok(!input.receipts.some(({ type }) => type === 'reasoning'))

      return { guidance: '', progress: '页面已进入测试阶段。' }
    },
  })
  const task = f.start()

  await settle()
  const turn = f.turns.at(-1)!
  const message = { id: 'comment', type: 'agentMessage', text: '' }

  turn.items.push(message)

  f.team.event('turn.item', { turnId: turn.id, item: { ...message } }, 'thread')

  message.text = 'CLI 原文字串：页面已写好，准备跑测试'

  f.team.event(
    'turn.delta',
    { turnId: turn.id, itemId: message.id, delta: message.text },
    'thread',
  )
  const command = {
    id: 'command',
    type: 'commandExecution',
    status: 'inProgress',
    text: '内部命令',
  }

  turn.items.push(command)

  f.team.event('turn.item', { turnId: turn.id, item: command }, 'thread')

  await settle()

  assert.deepEqual(f.receiptSummaries, ['1/1 · AI全栈 · 页面已进入测试阶段。'])

  f.team.event('turn.item', { turnId: turn.id, item: command }, 'thread')

  await settle()

  assert.equal(f.receiptSummaries.length, 1)

  f.finish('completed')

  await task
})

test('默认按对应会话的完成状态结束，允许无正文或无完成标记', async () => {
  for (const [status, error, text] of [
    ['completed', undefined, '已生成文件。'],
    ['completed', undefined, ''],
    ['completed', '执行错误', ''],
    ['failed', undefined, ''],
    ['interrupted', undefined, ''],
  ] as const) {
    let reviews = 0
    const f = fixture({
      review: async () => {
        reviews++

        return '缺少复测证据'
      },
    })
    const task = f.start(
      { feature: { ...job, args: { ...job.args, confirm: true } } },
      undefined,
      false,
    )

    await settle()

    f.finish(status, error, text)

    await task

    const succeeded = status === 'completed' && !error

    assert.equal(f.progress.at(-1)?.status, succeeded ? 'completed' : 'failed')

    assert.equal(f.dispatched.length, 1)

    assert.equal(reviews, 0)

    if (succeeded) {
      assert.equal(f.progress.at(-1)?.reply, '各步执行会话已完成。')

      assert.doesNotMatch(
        f.dispatched[0].settings?.customInstructions ?? '',
        new RegExp('【本步完成】'),
      )
    }
  }
})

test('继续先前卡在验收的项目任务时直接使用已完成的原轮', async () => {
  for (const hasNextStep of [false, true]) {
    const f = fixture({
      review: async () => '这里的证据不会再被核对',
    })

    f.finish('completed', undefined, '引擎已启动。')

    const checkpoint = {
      index: 0,
      turnCount: 1,
      turnId: 'old',
      results: [],
      ...(hasNextStep
        ? { pendingReview: { repairs: 1 } }
        : { reviewIssue: '缺少重试后的验证输出' }),
    }
    const plan = hasNextStep ? { features: [job, job] } : { feature: job }

    await assert.rejects(
      f.start(plan, { ...checkpoint, turnId: 'unrelated' }),
      new RegExp('原会话仍在运行或已有变化'),
    )

    const retry = f.start(plan, checkpoint)

    await settle()

    if (hasNextStep) {
      assert.equal(f.dispatched.length, 1)

      assert.doesNotMatch(
        f.dispatched[0].text ?? '',
        new RegExp('验收待完善|继续这一步'),
      )

      f.finish('completed', undefined, '')
    }

    await retry

    assert.equal(f.dispatched.length, hasNextStep ? 1 : 0)

    assert.equal(f.progress.at(-1)?.status, 'completed')

    assert.match(f.progress.at(-1)?.detail ?? '', new RegExp('引擎已启动'))
  }
})

test('多步任务按最终答复核对，无完成标记也只派发一次', async () => {
  const reports: string[] = []
  const f = fixture({
    reviewProjectResults: true,
    review: async (_, input) => {
      reports.push(input.evidence)

      return ''
    },
  })
  const task = f.start({ features: [job, job] })

  await settle()
  const turn = f.turns.at(-1)!

  turn.status = 'completed'

  turn.items = [
    { id: '1', type: 'agentMessage', phase: 'commentary', text: '正在分析' },
    {
      id: '2',
      type: 'agentMessage',
      phase: 'final_answer',
      text: '原因是重复订阅。',
    },
    { id: '3', type: 'agentMessage', text: '' },
  ]

  f.team.event('turn.completed', { turn }, f.record.id)

  f.team.event('turn.completed', { turn }, f.record.id)

  await settle()

  assert.deepEqual(reports, ['原因是重复订阅。'])

  f.finish('completed', undefined, '建议在退出时解除订阅。')

  await task

  assert.deepEqual(reports, ['原因是重复订阅。', '建议在退出时解除订阅。'])

  assert.equal(f.dispatched.length, 2)

  assert.equal(f.progress.at(-1)?.status, 'completed')
})

test('核对服务中断后继续只核对原轮，不重复执行任务', async () => {
  const reviewed: string[] = []
  const f = fixture({
    reviewProjectResults: true,
    review: async (_, { turn }) => {
      reviewed.push(turn.id)

      if (reviewed.length === 1) {
        throw new Error('核对服务超时')
      }

      return ''
    },
  })
  const task = f.start()

  await settle()

  f.finish('completed')

  await task

  const stopped = f.progress.at(-1)!

  assert.equal(stopped.status, 'failed')

  assert.ok(stopped.checkpoint)
  const retry = f.start(undefined, stopped.checkpoint)

  await settle()

  assert.equal(f.dispatched.length, 1)

  await retry

  assert.deepEqual(reviewed, ['t1', 't1'])

  assert.equal(f.progress.at(-1)?.status, 'completed')
})

test('旧任务因缺少完成标记暂停时，继续先核对已保存的答复', async () => {
  const reports: string[] = []
  const f = fixture({
    reviewProjectResults: true,
    review: async (_, { evidence }) => {
      reports.push(evidence)

      return ''
    },
  })

  f.finish('completed', undefined, '页面卡顿源于重复计算。')
  const retry = f.start(undefined, {
    index: 0,
    turnCount: 1,
    turnId: 'old',
    results: [],
    reviewIssue: '完成回执缺少可核对的结果，请补齐产出与验收证据。',
  })

  await settle()

  assert.equal(f.dispatched.length, 0)

  await retry

  assert.deepEqual(reports, ['页面卡顿源于重复计算。'])

  assert.equal(f.progress.at(-1)?.status, 'completed')
})

test('进度、空答复和空标记均不能当作最终结果，自动补做有上限', async () => {
  for (const text of ['', '【本步完成】', '准备开始']) {
    const f = fixture({
      reviewProjectResults: true,
      review: async () => assert.fail('不应核对空结果或进度'),
    })
    const task = f.start()

    for (let i = 0; i < 2; i++) {
      await settle()
      const turn = f.turns.at(-1)!

      turn.status = 'completed'

      turn.items = [
        {
          id: 'info',
          type: 'agentMessage',
          phase: text === '准备开始' ? 'commentary' : 'final_answer',
          text,
        },
      ]

      f.team.event('turn.completed', { turn }, f.record.id)
    }

    await task

    assert.equal(f.dispatched.length, 2)

    assert.equal(f.progress.at(-1)?.status, 'failed')

    assert.match(
      f.progress.at(-1)?.detail ?? '',
      new RegExp('没有收到最终答复'),
    )
  }
})

test('CLI 回报完成后先独立验收，未通过原会话补做，第二次验收通过才完成', async () => {
  const reviews: string[] = []
  const f = fixture({
    reviewProjectResults: true,
    review: async (_, input) => {
      reviews.push(input.turn.id)

      return reviews.length === 1 ? '缺少复测截图' : ''
    },
  })
  const task = f.start()

  await settle()

  f.finish('completed')

  await settle()

  assert.deepEqual(reviews, ['t1'])

  assert.deepEqual(
    f.dispatched.map(({ threadId }) => threadId),
    ['thread', 'thread'],
  )

  assert.match(f.dispatched[1].text ?? '', new RegExp('缺少复测截图'))

  assert.equal(f.progress.at(-1)?.status, 'running')

  f.finish('completed')

  await task

  assert.deepEqual(reviews, ['t1', 't2'])

  assert.equal(f.progress.at(-1)?.status, 'completed')
})

test('独立验收读回项目文件，缺失或越界产出不能靠完成报告通过', async () => {
  const projectPath = join(process.env.CODER_CONFIG_DIR!, randomUUID())

  await mkdir(projectPath)
  const change = { path: 'result.txt', kind: 'add' as const, diff: '' }
  const review = {
    projectPath,
    requirement: '结果文件已生成',
    evidence: '文件已写入',
    turn: {
      id: 't1',
      status: 'completed',
      items: [{ id: 'file', text: '', type: 'fileChange', changes: [change] }],
    },
  }

  assert.match(
    await reviewAssistantResult(review, async () =>
      assert.fail('文件缺失仍调用模型'),
    ),
    new RegExp('尚未找到'),
  )

  await writeFile(join(projectPath, change.path), 'result')

  assert.equal(
    await reviewAssistantResult(review, async (_instruction, input) => {
      assert.deepEqual(JSON.parse(input).files, [
        { name: 'result.txt', exists: true, size: 6 },
      ])

      return JSON.stringify({ passed: true, reason: '文件读回成功' })
    }),
    '',
  )

  change.path = '../outside.txt'

  assert.match(
    await reviewAssistantResult(review, async () =>
      assert.fail('产出越界仍调用模型'),
    ),
    new RegExp('项目目录外'),
  )
})

test('分工先按需切换知识库并补齐共享技能，后续同一任务复用已登记技能', async () => {
  const root = join(process.env.CODER_CONFIG_DIR!, randomUUID())
  const library = new SkillManagement(
    join(root, 'shared'),
    join(root, 'desktop'),
    async () => ({ data: [] }),
  )
  let changes = 0
  const skills = new AssistantSkills(
    library,
    () => true,
    () => {
      changes++
    },
  )
  const f = fixture({ skills, knowledgeScope: ['allowed-collection'] })
  const name = 'check-page-layout'
  const body = '在目标宽度核对页面布局，并记录实际观察结果。'
  const addition = {
    id: 'skill.create',
    args: { name, body, description: '检查页面布局' },
  }
  const settings = [true, false, true]

  assert.throws(
    () =>
      proposeFeature({ features: [addition, job] }, base(), f.team.agents()),
    new RegExp('无关的创建操作'),
  )

  for (const [index, knowledge] of settings.entries()) {
    const task = f.start({
      features: [
        addition,
        { ...job, args: { ...job.args, knowledge, skill: name } },
      ],
    })

    for (let round = 0; f.dispatched.length <= index && round < 30; round++) {
      await settle()
    }

    assert.equal(f.dispatched[index]?.threadId, 'thread')

    assert.match(
      f.dispatched[index].settings?.customInstructions ?? '',
      new RegExp(body),
    )

    f.finish('completed')

    await task
  }

  assert.equal(changes, 1)

  assert.deepEqual(f.scopes, [[], 'all'])

  const [saved] = (await library.list()).skills

  assert.equal(saved.name, name)

  assert.equal(library.read(saved.id).body.trim(), body)
})

test('旧端拒绝新参数，确认操作拒绝自动领取，不能自动改写用户确认内容', () => {
  const { team } = fixture()
  const old = { ...base(), workspace: { ...workspace, version: 3 } }

  assert.equal(featuresFor(old)?.length, 17)

  assert.equal(featuresFor(base())?.length, 25)

  assert.throws(
    () => proposeFeature({ feature: job }, old, team.agents()),
    new RegExp('版本'),
  )

  for (const feature of [
    { id: 'settings.update', args: { memory: false } },
    { id: 'thread.send', args: { text: '付费购买' } },
    { id: 'thread.send', args: { text: '继续', confirm: true } },
    { id: 'skill.delete', args: { skill: 'test' } },
  ]) {
    const item = base()

    Object.assign(item, proposeFeature({ feature }, item, team.agents()))

    assert.throws(() => updateFeature([item], request), new RegExp('确认'))

    assert.equal(item.feature?.status, 'pending')
  }
  const item = base()

  Object.assign(item, proposeFeature({ feature: job }, item, team.agents()))

  assert.throws(
    () => updateFeature([item], { ...request, taskEdits: [] }),
    new RegExp('确认'),
  )

  assert.throws(
    () => updateFeature([item], { ...request, threadId: undefined }),
    new RegExp('会话'),
  )

  assert.throws(
    () =>
      proposeFeature(
        {
          features: [
            job,
            { ...job, args: { ...job.args, thread: '其他', project: '当前' } },
          ],
        },
        item,
        team.agents(),
      ),
    new RegExp('同一会话'),
  )
})

test('原会话先压缩，额度重试只中断一次，收到原轮终态再换模型，按最终结果去重保存', async () => {
  const f = fixture({ full: true })
  const step = { ...job, args: { ...job.args, knowledge: true } }
  const run = f.start({ features: [step, step] })

  await settle()

  assert.deepEqual(f.actions, [
    'thread.resume',
    'thread.capabilities',
    'thread.compact',
  ])

  f.team.event('thread.compacted', {}, 'thread')

  await settle()

  assert.ok(f.actions.includes('thread.knowledgeScope'))

  f.finish('completed')

  await settle()

  assert.equal(f.notes.length, 0)
  const signal = { turnId: 't2', message: 'HTTP 429', willRetry: true }

  f.team.event('turn.error', signal, 'thread')

  f.team.event('turn.error', signal, 'thread')

  await settle()

  assert.equal(f.actions.filter((x) => x === 'turn.interrupt').length, 1)

  assert.equal(f.turns.length, 3)

  assert.equal(f.record.execution.provider, 'codex')

  f.finish('interrupted')

  await settle()

  assert.equal(f.record.execution.provider, 'codex2')

  assert.equal(f.turns.length, 4)

  f.finish('completed')

  await run

  assert.equal(f.progress.at(-1)?.status, 'completed')

  assert.equal(f.notes.length, 1)

  assert.match(f.progress.at(-1)!.detail!, new RegExp('已保存到知识库'))
})

test('备用失败或耗尽保留手工恢复位置，主动停止与未知结果不再派发', async () => {
  for (const mode of [
    'reject',
    'none',
    'cancel',
    'edited',
    'approval',
    'network',
  ]) {
    const f = fixture({ reject: mode === 'reject', noBackup: mode === 'none' })
    const run = f.start()

    await settle()

    if (mode === 'edited') {
      f.record.executionRevision++
    }

    if (mode === 'approval') {
      f.team.event(
        'approval.request',
        { turnId: 't1', id: 'approval' },
        'thread',
      )
    }

    if (mode === 'network') {
      f.team.event('thread.runtimeOffline', {}, 'thread')
    } else {
      f.finish(
        mode === 'cancel' ? 'cancelled' : 'failed',
        mode === 'cancel' ? undefined : 'insufficient_quota',
      )
    }

    await run
    const last = f.progress.at(-1)!

    assert.equal(last.status, 'failed')

    assert.equal(last.checkpoint?.index, 0)

    assert.equal(last.checkpoint?.turnId, 't1')

    assert.equal(f.turns.length, 2)

    assert.equal(f.notes.length, 0)

    if (mode === 'reject') {
      assert.match(last.detail!, new RegExp('备用模型'))
    }

    if (mode === 'cancel') {
      assert.equal(last.block, 'stopped')
    }
  }
})

test('忙碌会话不发送，原文消息不采集经验，未确认入库不报告成功', async () => {
  const blocked = fixture({ busy: true })

  await assert.rejects(blocked.start(), new RegExp('排队'))

  assert.deepEqual(blocked.actions, ['thread.resume'])
  const f = fixture()
  const direct = f.start({
    feature: { id: 'thread.send', args: { text: '检查' } },
  })

  await settle()

  f.finish('completed')

  await direct

  assert.equal(f.notes.length, 0)
  const failing = fixture({ writeFail: true })
  const run = failing.start()

  await settle()

  failing.finish('completed')

  await run

  assert.match(failing.progress.at(-1)!.detail!, new RegExp('未确认保存'))
})

test('上下文错误只自动压缩一次，备用额度用尽不循环', async () => {
  const f = fixture()
  const run = f.start()

  await settle()

  f.finish('failed', 'context_length_exceeded')

  await settle()

  assert.equal(f.actions.at(-1), 'thread.compact')

  f.team.event('thread.compacted', {}, 'thread')

  await settle()

  f.finish('failed', '429')

  await settle()

  f.finish('failed', '429')

  await run

  assert.equal(f.turns.length, 4)

  assert.equal(f.progress.at(-1)?.block, 'quota')

  assert.equal(f.progress.at(-1)?.checkpoint?.turnCount, 4)
})

test('小R规划额度不足时使用已配置模型，原默认保持不变，排除计费及失效接入', async (t) => {
  const f = fixture()
  const api = ('api-' + '1'.repeat(32)) as `api-${string}`
  const local = ('api-' + '2'.repeat(32)) as `api-${string}`
  const models = new KnowledgeModels({
    list: () => ({ connections: [{ id: api }, { id: local, kind: 'local' }] }),
  } as never)
  const model = {
    id: 'primary',
    name: 'primary',
    efforts: ['low'],
    defaultEffort: 'low',
    isDefault: true,
  }

  await models.refresh(async () => [
    { provider: 'codex', models: [model] },
    { provider: 'codex2', models: [model] },
    { provider: api, models: [model] },
    { provider: local, models: [model] },
    { provider: 'codex3', models: [model], dormant: true },
  ])

  assert.deepEqual(
    models.alternatives().map((row) => row.provider),
    ['codex', 'codex2', local],
  )
  const calls: string[] = []

  t.mock.method(models, 'executeAssistant', async (id: string) => {
    calls.push(id)

    if (calls.length === 1) {
      throw new Error('usage limit reached')
    }

    return JSON.stringify({ feature: { id: 'thread.status', args: {} } })
  })
  const service = new PersonalAssistant(
    f.path + '-assistant',
    models,
    () => {},
    undefined,
    undefined,
    undefined,
    f.team,
  )

  t.after(() => service.close())
  const before = service.state().model

  service.apply({
    kind: 'send',
    text: '查看状态',
    session: 'session01',
    requestId: randomUUID(),
    revision: service.state().revision,
    workspace,
    fallback: base().model,
  })

  await settle()

  assert.deepEqual(calls, ['cli:codex:primary', alternate.id])

  assert.equal(service.state().turns.at(-1)?.feature?.call.id, 'thread.status')

  assert.deepEqual(service.state().model, before)
})
