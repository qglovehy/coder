import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fullStackPromptDescription } from '@coder/protocol/promptLibrary'
import { join } from 'node:path'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { Agent, MockAgent } from 'undici'
import {
  setImmediate as settle,
  setTimeout as delay,
} from 'node:timers/promises'
import { AssistantTeam, type TaskProgress } from '../src/services/AssistantTeam'
import {
  delegationProblem,
  editProjectTask,
  featuresFor,
  proposeFeature,
  reviewAssignment,
  updateFeature,
} from '../src/services/AssistantFeatures'
import { PromptLibrary } from '../src/services/PromptLibrary'
import { PersonalAssistant } from '../src/services/PersonalAssistant'
import type { AssistantTurn } from '@coder/protocol/assistant'
import type { RemoteTurn } from '@coder/protocol/remote'
import { mixedAnswerVersion } from '@coder/mixed-answer/source'
import { presentConversationTurn } from '@coder/protocol/conversationMixedAnswer'
import { ProjectRegistry } from '../src/project/ProjectRegistry'
import {
  assistantWorkProject,
  newProjectTaskVersion,
  workspaceKnowledgeCaptureVersion,
} from '../../../packages/feature-catalog/src/workspace'

test('追加提示词如果偏离原话，先请模型复核', () => {
  const message = '把AI全栈的提示词补充一句，完成后附上自测结论'
  const inspect = (append: string) =>
    delegationProblem(
      { feature: { id: 'agent.update', args: { agent: 'AI全栈', append } } },
      undefined,
      message,
    )

  assert.match(inspect('必须执行整个流程')!.reason, new RegExp('逐字'))

  assert.equal(inspect('完成后附上自测结论。'), undefined)
})

test('缺少邮箱工具时重新判断目标，制作功能交给项目会话，读取仍需授权', async (t) => {
  const { team, path, turns, messages } = fixture({
    review: async () => '',
    publishTool: async () => ({
      pluginId: 'mock-account',
      name: '模拟账号工具',
      needsAuthorization: true,
    }),
  })
  const requests: string[] = []
  const assistant = new PersonalAssistant(
    path + '-mail',
    {
      list: () => [{ id: 'test', label: 'test' }],
      complete: async (_, _prompt, input) => {
        const { routingError, message } = JSON.parse(input)

        if (!routingError) {
          return JSON.stringify({ information: { topic: 'mail' } })
        }

        requests.push(message)

        assert.match(routingError.reason, new RegExp('使用能力还是制作能力'))

        if (message === '帮我读最新的 163 邮件') {
          return JSON.stringify({
            answer: '读取真实邮件前需要连接并授权邮箱。',
          })
        }

        return JSON.stringify({
          feature: {
            id: 'project.task',
            args: {
              project: assistantWorkProject.id,
              agent: 'AI全栈',
              goal: '制作能读取 163 最新邮件的只读工具',
              task: '开发连接器并用模拟收件箱测试',
              acceptance: '能按时间取得最新邮件，并在工具内提供授权设置',
              toolDraft: true,
            },
          },
        })
      },
    },
    () => {},
    {
      request: async <T>(action: string) => {
        if (action === 'assistant.catalog') {
          return [] as T
        }

        assert.equal(action, 'assistant.toolCatalog')

        return { tools: [], sources: [], readTools: [] } as T
      },
    },
    undefined,
    undefined,
    team,
  )

  t.after(() => assistant.close())
  const build = '我需要一个能读取 163 最新邮件的功能，做一下'
  const read = '帮我读最新的 163 邮件'

  for (const text of [build, read]) {
    assistant.apply({
      kind: 'send',
      text,
      session: 'session01',
      requestId: randomUUID(),
      revision: assistant.state().revision,
      workspace: { version: newProjectTaskVersion, context: 'context01' },
      fallback: { id: 'test', effort: '' },
    })

    await settle()
    const turn = assistant.state().turns.at(-1)!

    if (text === build) {
      assert.equal(turn.feature?.status, 'pending')

      assert.equal(turn.feature?.call.id, 'project.task')

      assert.equal(turn.feature?.call.args.toolDraft, true)

      assert.doesNotMatch(turn.reply!, new RegExp('请核对|请确认'))

      assert.deepEqual(messages, [])

      assistant.apply(
        {
          ...claim,
          target: turn.id,
          projectId: assistantWorkProject.id,
          automatic: true,
          requestId: randomUUID(),
          revision: assistant.state().revision,
        },
        'codex',
      )

      await settle()

      assert.equal(messages.length, 1)

      assert.match(messages[0], new RegExp('实际运行模拟测试'))

      assert.equal(
        assistant.state().turns.at(-1)?.feature?.task?.threadId,
        'thread',
      )

      team.event(
        'turn.completed',
        {
          turn: {
            ...turns[0],
            status: 'completed',
            items: [
              {
                id: 'tests',
                type: 'commandExecution',
                status: 'completed',
                text: '$ node --test\n1 test passed',
              },
              {
                id: 'result',
                type: 'agentMessage',
                text: '模拟收件箱测试通过。实际邮箱等待授权。\n【本步完成】',
              },
            ],
          },
        },
        'thread',
      )

      await settle()

      assert.equal(assistant.state().turns.at(-1)?.feature?.status, 'completed')
    } else {
      assert.equal(turn.feature, undefined)

      assert.match(turn.reply ?? '', new RegExp('授权邮箱'))
    }
  }

  assert.deepEqual(requests, [build, read])
})

test('小R确认后创建项目并把同一个项目交给 CLI，会话启动失败时保留项目', async (t) => {
  for (const failStart of [false, true]) {
    const root = join(process.env.CODER_CONFIG_DIR!, randomUUID())

    await mkdir(root)
    const path = join(root, '网页小游戏')
    const storage = join(root, 'projects.json')
    const registry = new ProjectRegistry([], storage)
    const library = new PromptLibrary(join(root, 'prompts.json'))
    const turns: RemoteTurn[] = []
    const actions: string[] = []
    const workspace = {
      registry,
      history: { conversations: new Map() },
      handle: async (
        _: unknown,
        action: string,
        payload: Record<string, string> & {
          settings?: { agentId: string; customInstructions: string }
        },
        _client: unknown,
        assistantAgent?: { pin?: string },
      ) => {
        actions.push(action)

        if (action === 'project.add') {
          assert.equal(payload.path, path)

          return registry.add(payload.path, payload.name)
        }
        const project = registry.projectForPath(path)

        assert.ok(project)

        assert.equal(payload.projectId, project.id)

        if (action === 'thread.start') {
          if (failStart) {
            throw new Error('CLI 启动失败')
          }
          const thread = {
            id: 'snake-thread',
            projectId: project.id,
            turns,
            execution: { provider: 'codex' },
            executionRevision: 0,
          }

          workspace.history.conversations.set(thread.id, thread)

          return thread
        }

        assert.equal(action, 'turn.start')

        assert.equal(payload.threadId, 'snake-thread')

        assert.match(payload.text, new RegExp('实现网页贪吃蛇'))

        assert.equal(
          payload.settings?.agentId,
          library.agents().library.categories.at(-1)?.id,
        )

        assert.equal(assistantAgent?.pin, payload.settings?.agentId)

        assert.match(
          payload.settings!.customInstructions,
          new RegExp('用浏览器核对玩法'),
        )
        const turn = { id: 'snake-turn', status: 'inProgress', items: [] }

        turns.push(turn)

        return turn
      },
    }
    const team = new AssistantTeam(
      workspace as unknown as ConstructorParameters<typeof AssistantTeam>[0],
      library,
      () => {},
      () => true,
    )
    let planning = 0
    const service = new PersonalAssistant(
      join(root, 'assistant.json'),
      {
        list: () => [{ id: 'test', label: 'test' }],
        complete: async (_, _prompt, input) => {
          planning++
          const correction = JSON.parse(input).routingError

          if (planning === 2) {
            assert.match(correction.reason, new RegExp('上次计划未执行'))
          }

          return JSON.stringify({
            features: [
              { id: 'project.add', args: { name: '网页小游戏', path } },
              ...(planning === 1
                ? [{ id: 'thread.new', args: { project: '网页小游戏' } }]
                : []),
              {
                id: 'agent.create',
                args: {
                  name: '网页游戏开发',
                  description: '开发网页小游戏并验证规则和交互',
                  instructions: '开发游戏并用浏览器核对玩法。',
                },
              },
              {
                id: 'project.task',
                args: {
                  project: '网页小游戏',
                  agent: '网页游戏开发',
                  agentReason: '需要验证浏览器中的游戏规则和交互。',
                  goal: '完成第一个小游戏',
                  task: '实现网页贪吃蛇',
                  acceptance: '可在浏览器开始游戏',
                },
              },
            ],
          })
        },
      },
      () => {},
      undefined,
      undefined,
      undefined,
      team,
    )

    t.after(() => service.close())
    const latest = () => service.state().turns.at(-1)!

    service.apply({
      kind: 'send',
      text: '在 ' + path + ' 新建游戏项目并做一个贪吃蛇',
      session: 'session01',
      requestId: randomUUID(),
      revision: service.state().revision,
      workspace: { version: 7, context: 'context01' },
      fallback: { id: 'test', effort: '' },
    })

    await settle()

    assert.equal(planning, 2)

    assert.equal(latest().feature?.status, 'pending')

    assert.equal(library.agents().revision, 0)

    await assert.rejects(stat(path), { code: 'ENOENT' })
    const confirm = {
      kind: 'feature',
      status: 'running',
      context: 'context01',
      target: latest().id,
      requestId: randomUUID(),
      revision: service.state().revision,
    } as const

    service.apply(confirm, 'codex')

    service.apply(confirm, 'codex')
    const deadline = Date.now() + 3000

    while (
      !turns.length &&
      latest().feature?.status === 'running' &&
      Date.now() < deadline
    ) {
      await delay(10)
    }

    assert.equal((await stat(path)).isDirectory(), true)
    const saved = new ProjectRegistry([], storage).projectForPath(path)

    assert.ok(saved)

    assert.equal(latest().feature?.task?.projectId, saved.id)

    if (failStart) {
      assert.deepEqual(actions, ['project.add', 'thread.start'])

      assert.equal(latest().feature?.status, 'failed')

      assert.match(latest().feature?.detail ?? '', new RegExp('会话启动失败'))

      assert.equal(latest().feature?.task?.threadId, undefined)
    } else {
      assert.deepEqual(actions, ['project.add', 'thread.start', 'turn.start'])

      assert.equal(latest().feature?.status, 'running')

      team.event(
        'turn.completed',
        {
          turn: {
            ...turns[0],
            status: 'completed',
            items: [
              {
                id: 'result',
                type: 'agentMessage',
                text: '浏览器启动检查已通过。\n【本步完成】',
              },
            ],
          },
        },
        'snake-thread',
      )

      await settle()

      assert.equal(latest().feature?.status, 'completed')

      assert.equal(latest().feature?.task?.threadId, 'snake-thread')

      assert.equal(
        library.agents().library.categories.at(-1)?.description,
        '开发网页小游戏并验证规则和交互',
      )

      const progress = latest().feature?.task?.progress?.map(({ text }) => text)

      assert.ok(progress?.some((text) => text.includes('网页游戏开发')))

      assert.ok(
        progress?.some((text) =>
          text.includes('需要验证浏览器中的游戏规则和交互。'),
        ),
      )

      assert.equal(progress?.at(-1), '项目任务已完成。')
    }
  }
})

const base = (): AssistantTurn => ({
  text: '电商项目内写个贪吃蛇游戏并运行',
  session: 'session01',
  id: 'request01',
  workspace: { version: 2, context: 'context01' },
  startedAt: Date.now(),
  completedAt: Date.now(),
  model: { id: 'test', effort: '' },
})
const create = {
  id: 'agent.create',
  args: {
    name: '交互验收',
    instructions: '核对交互。',
    description: '测试网页交互',
  },
}
const job = {
  id: 'project.task',
  args: {
    project: '电商',
    goal: '写贪吃蛇并运行',
    task: '启动并验证交互',
    agent: '交互验收',
    acceptance: '实际可玩',
  },
}
const claim = {
  kind: 'feature',
  target: 'request01',
  context: 'context01',
  status: 'running',
  projectId: 'p',
} as const
/** 创建隔离的测试环境。
 * @param options 需要替换的验收、登记和读取服务。
 */
function fixture(
  options: {
    review?: ConstructorParameters<typeof AssistantTeam>[6]
    publishTool?: ConstructorParameters<typeof AssistantTeam>[9]
    useTool?: ConstructorParameters<typeof AssistantTeam>[10]
    newThreads?: boolean
  } = {},
) {
  const path = join(process.env.CODER_CONFIG_DIR!, randomUUID())
  const library = new PromptLibrary(path)
  const turns: RemoteTurn[] = []
  const messages: string[] = []
  const instructions: (string | undefined)[] = []
  const standalone = { ...assistantWorkProject, path }
  const record = { turns, projectId: 'p', execution: { provider: 'codex' } }
  const conversations = new Map([['thread', record]])
  const workspace = {
    registry: {
      list: (includeAssistant?: boolean) =>
        includeAssistant
          ? [standalone]
          : [{ id: 'p', name: '电商项目', path: '/test' }],
      ensureAssistantWorkspace: () => standalone,
    },
    history: { conversations },
    handle: async (
      _: unknown,
      action: string,
      payload: {
        projectId: string
        threadId?: string
        text?: string
        settings?: { customInstructions?: string }
      },
    ) => {
      if (action === 'thread.start') {
        if (options.newThreads) {
          const id = randomUUID()

          conversations.set(id, {
            ...record,
            projectId: payload.projectId,
            turns: [],
          })

          return { id }
        }

        record.projectId = payload.projectId

        return { id: 'thread' }
      }

      if (payload.text) {
        messages.push(payload.text)

        instructions.push(payload.settings?.customInstructions)
      }
      const turn = {
        id: 'turn' + turns.length,
        status: 'inProgress',
        items: [],
      }

      turns.push(turn)

      if (options.newThreads && payload.threadId) {
        conversations.get(payload.threadId)?.turns.push(turn)
      }

      return turn
    },
  }
  const team = new AssistantTeam(
    workspace as unknown as ConstructorParameters<typeof AssistantTeam>[0],
    library,
    () => {},
    () => true,
    () => [],
    undefined,
    options.review,
    undefined,
    undefined,
    options.publishTool,
    options.useTool,
  )
  /** 模拟确认分工方案。
   * @param plan 模型返回的操作方案。
   */
  function confirm(plan: Record<string, unknown>) {
    const item = { ...base(), ...proposeFeature(plan, base(), team.agents()) }

    updateFeature([item], claim)

    return item
  }

  return { team, turns, confirm, library, path, messages, instructions, record }
}

test('小R使用配置的 Codex 轮次取回生图原件', async () => {
  const calls: {
    provider: string
    action: string
    payload: Record<string, unknown>
  }[] = []
  const path = join(process.env.CODER_CONFIG_DIR!, randomUUID())
  const images = [
    {
      id: 'generated',
      name: 'pic.png',
      kind: 'image' as const,
      mime: 'image/png',
      size: 4,
    },
  ]
  const workspace = {
    registry: {
      ensureAssistantWorkspace: () => ({ ...assistantWorkProject, path }),
    },
    handle: async (
      provider: string,
      action: string,
      payload: Record<string, unknown>,
    ) => {
      calls.push({ provider, action, payload })

      if (action === 'thread.start') {
        return { id: 'image-thread' }
      }

      if (action === 'turn.start') {
        return {
          id: 'image-turn',
          status: 'completed',
          items: [
            {
              id: 'answer',
              type: 'agentMessage',
              text: '',
              attachments: images,
            },
          ],
        }
      }

      assert.equal(action, 'attachment.read')

      assert.equal(payload.id, 'generated')

      return { offset: 4, data: Buffer.from([1, 2, 3, 4]).toString('base64') }
    },
  }
  const team = new AssistantTeam(
    workspace as unknown as ConstructorParameters<typeof AssistantTeam>[0],
    new PromptLibrary(path),
    () => {},
    () => true,
  )
  const result = await team.generateImages(
    { provider: 'codex2', model: 'selected', effort: 'low' },
    '用生图工具画一张图',
    'agent',
    [],
    new AbortController().signal,
  )

  assert.deepEqual(result, [Buffer.from([1, 2, 3, 4])])

  assert.ok(calls.every(({ provider }) => provider === 'codex2'))

  assert.deepEqual(calls[1].payload, {
    projectId: assistantWorkProject.id,
    threadId: 'image-thread',
    model: 'selected',
    effort: 'low',
    settings: { agentId: 'agent' },
    text: '用生图工具画一张图',
  })
})

test('项目耗时随任务保存，等待审批和失败后暂停，继续时保留已用时长', async (t) => {
  const { team, path } = fixture()
  const start = 1700000000000
  const clock = t.mock.timers

  clock.enable({ apis: ['Date'], now: start })
  const reports: ((progress: TaskProgress) => void)[] = []

  const capture: AssistantTeam['run'] = async (
    _item,
    _project,
    _execution,
    report,
  ) => {
    reports.push(report)
  }

  t.mock.method(team, 'run', capture)
  const models = {
    list: () => [{ id: 'test', label: 'test' }],
    complete: async () =>
      JSON.stringify({
        feature: {
          id: 'project.task',
          args: {
            project: assistantWorkProject.id,
            agent: 'AI全栈',
            goal: '检查工作区',
            task: '核对工作区内容',
            acceptance: '给出检查结果',
          },
        },
      }),
  }
  const service = new PersonalAssistant(
    path + '-timing',
    models,
    () => {},
    undefined,
    undefined,
    undefined,
    team,
  )

  t.after(() => service.close())
  const latest = () => service.state('session01').turns[0]!
  const timing = () => latest().feature?.task?.timing

  service.apply({
    kind: 'send',
    session: 'session01',
    text: '检查工作区',
    requestId: randomUUID(),
    revision: service.state().revision,
    workspace: { version: newProjectTaskVersion, context: 'context01' },
    fallback: { id: 'test', effort: '' },
  })

  await settle()

  assert.equal(latest().feature?.status, 'pending')
  const replyCompletedAt = latest().completedAt

  assert.equal(timing(), undefined)

  clock.setTime(start + 5000)
  const confirmation = {
    ...claim,
    target: latest().id,
    projectId: assistantWorkProject.id,
    requestId: randomUUID(),
    revision: service.state().revision,
    modelProvider: 'codex',
    model: 'first-model',
  } as const

  service.apply(confirmation, 'codex')

  assert.deepEqual(timing(), { startedAt: start + 5000, elapsedMs: 0 })

  clock.setTime(start + 6000)

  service.apply(confirmation, 'codex')

  assert.equal(reports.length, 1)

  assert.deepEqual(timing(), { startedAt: start + 5000, elapsedMs: 0 })

  clock.setTime(start + 8000)

  reports[0]({ status: 'running', reply: '等待审批', block: 'approval' })

  assert.deepEqual(timing(), { elapsedMs: 3000 })

  clock.setTime(start + 11000)

  reports[0]({ status: 'running', reply: '等待补充', block: 'input' })

  assert.deepEqual(timing(), { elapsedMs: 3000 })

  clock.setTime(start + 16000)

  reports[0]({ status: 'running', reply: '继续执行' })

  assert.deepEqual(timing(), { startedAt: start + 16000, elapsedMs: 3000 })

  clock.setTime(start + 18000)

  reports[0]({
    status: 'failed',
    reply: '模型额度不足',
    block: 'quota',
    threadId: 'thread',
    checkpoint: { index: 0, turnCount: 1, results: [] },
  })

  assert.deepEqual(timing(), { elapsedMs: 5000 })

  clock.setTime(start + 25000)
  const resume = {
    ...confirmation,
    projectId: undefined,
    requestId: randomUUID(),
    revision: service.state().revision,
    resumeTask: true,
  }

  assert.throws(() => service.apply(resume, 'codex'), new RegExp('额度不足'))

  assert.deepEqual(timing(), { elapsedMs: 5000 })

  service.apply({ ...resume, model: 'second-model' }, 'codex')

  assert.deepEqual(timing(), { startedAt: start + 25000, elapsedMs: 5000 })

  clock.setTime(start + 29000)

  reports[1]({ status: 'completed', reply: '任务完成' })

  assert.deepEqual(timing(), { elapsedMs: 9000 })

  assert.equal(latest().completedAt, replyCompletedAt)
  const saved = JSON.parse(await readFile(path + '-timing', 'utf8'))

  assert.deepEqual(saved.turns[0].feature.task.timing, { elapsedMs: 9000 })
})

test('小R用正文说明模型，无法路由的明确问题只派发一次', async (t) => {
  const { team, path, turns, messages } = fixture({ newThreads: true })
  const identity = '你是什么大模型 详细点'
  const capability = '你都知道什么'
  const query = '查一下明天苏州的天气'
  const { name: agent } = team.agents().library.categories[0]
  const service = new PersonalAssistant(
    path + '.json',
    {
      list: () => [{ id: 'test', label: '测试小R模型' }],
      complete: async (_, prompt, input) => {
        const { message } = JSON.parse(input)

        if (message === identity || message === '查看小R设置') {
          return '{"feature":{"id":"settings.read","args":{"group":"assistant"}}}'
        }

        if (message === capability) {
          return '{}'
        }

        if (message === query) {
          return prompt.includes('{"simpleTask":true}') &&
            !prompt.includes('workspaceFeatures')
            ? '{"simpleTask":true}'
            : '{"feature":{"id":"unknown.operation","args":{}}}'
        }

        if (message === '三加四等于多少') {
          return '{"answer":"等于 7。"}'
        }

        if (message === '处理一下' || message === '付费购买一张票') {
          return message === '处理一下' ? '{}' : '{"simpleTask":true}'
        }

        return JSON.stringify({
          feature: {
            id: 'project.task',
            args: {
              project: message.includes('电商项目')
                ? 'p'
                : assistantWorkProject.id,
              agent,
              goal: message,
              task: message,
              acceptance: '返回处理结果',
              confirm: !message.includes('电商项目'),
              showTaskCard: true,
            },
          },
        })
      },
    },
    () => {},
    undefined,
    undefined,
    undefined,
    team,
  )

  t.after(() => service.close())

  const latest = () => service.state('session01').turns.at(-1)!
  const send = async (text: string) => {
    service.apply({
      kind: 'send',
      session: 'session01',
      text,
      requestId: randomUUID(),
      revision: service.state().revision,
      workspace: {
        version: workspaceKnowledgeCaptureVersion,
        context: 'context01',
      },
      fallback: { id: 'test', effort: '' },
    })

    await settle()

    return latest()
  }

  const model = await send(identity)

  assert.match(model.reply ?? '', new RegExp('测试小R模型'))

  assert.match(model.reply ?? '', new RegExp('执行会话'))

  assert.equal(model.feature, undefined)

  assert.equal((await send('查看小R设置')).feature?.call.id, 'settings.read')

  const threadIds = new Set()

  for (const [text, reply] of [
    [capability, '我可以用通用知识解释问题，也可以在授权后查询你指定的资料。'],
    [query, '已查询苏州明天的天气。'],
  ]) {
    const before = turns.length
    const planned = await send(text)
    const call = planned.feature?.call

    assert.equal(planned.feature?.status, 'pending')

    assert.equal(call?.args.project, assistantWorkProject.id)

    assert.equal(call?.args.task, text)

    assert.equal(call?.args.showTaskCard, false)

    assert.equal(call?.args.confirm, false)

    const automatic = {
      ...claim,
      automatic: true,
      target: planned.id,
      projectId: assistantWorkProject.id,
      model: 'fixture-cli-model',
      requestId: randomUUID(),
      revision: service.state().revision,
    }

    service.apply(automatic, 'codex')

    service.apply(automatic, 'codex')

    await settle()

    const running = latest().feature

    assert.equal(running?.status, 'running', running?.detail)

    assert.ok(latest().feature?.task?.progress?.length)

    assert.equal(turns.length, before + 1)

    assert.ok(messages.at(-1)?.includes(text))
    const threadId = running?.task?.threadId

    assert.ok(threadId)

    assert.ok(!threadIds.has(threadId))

    threadIds.add(threadId)

    team.event(
      'turn.completed',
      {
        turn: {
          ...turns.at(-1),
          status: 'completed',
          items: [{ type: 'agentMessage', text: reply }],
        },
      },
      threadId,
    )

    await settle()

    assert.equal(latest().feature?.status, 'completed')

    assert.equal(latest().reply, reply)

    assert.equal(latest().id, planned.id)
  }

  const afterExecution = await send('你是什么大模型，详细点')

  assert.match(afterExecution.reply ?? '', new RegExp('测试小R模型'))

  assert.match(
    afterExecution.reply ?? '',
    new RegExp('执行会话记录使用 fixture-cli-model'),
  )

  assert.equal((await send('三加四等于多少')).reply, '等于 7。')

  assert.equal(latest().feature, undefined)

  assert.equal(
    (await send('在电商项目里查一下构建失败')).feature?.call.args.project,
    'p',
  )

  assert.equal(
    (await send('删除旧备份，先让我确认')).feature?.call.args.confirm,
    true,
  )

  assert.equal(latest().feature?.status, 'pending')

  assert.equal((await send('付费购买一张票')).feature, undefined)

  assert.equal((await send('处理一下')).feature, undefined)

  assert.equal(turns.length, 2)
})

test('公开网页无静态正文时，小R下发一次只读工作目录任务并回传结果', async (t) => {
  const { team, path, messages, turns, record } = fixture()
  const agent = new Agent()

  agent.dispatch = agent.dispatch.bind(agent)
  const network = new MockAgent({ agent })
  const origin = 'https://example.com'
  const answer = '已核对公开资料并给出产品对比。'
  const checks: string[] = []

  t.after(() => network.close())

  network.disableNetConnect()

  t.mock.method(Agent.prototype, 'dispatch', network.dispatch.bind(network))
  const pool = network.get(origin)

  for (const [page, html] of [
    ['/new-task', '<main id="app"></main><script src="/app.js"></script>'],
    ['/restricted', '<main id="app"></main>'],
    ['/old-client', '<main id="app"></main>'],
    ['/readable', '<main>公开正文</main>'],
  ]) {
    pool.intercept({ path: page }).reply(200, html, {
      headers: { 'content-type': 'text/html' },
    })
  }

  const service = new PersonalAssistant(
    path + '.json',
    {
      list: () => [{ id: 'test', label: 'test' }],
      complete: async (_, prompt, input) => {
        const { message } = JSON.parse(input)

        if (prompt.startsWith('只判断 message 和 guidance')) {
          checks.push(message)

          return JSON.stringify({
            simpleTask: message.includes('/new-task'),
          })
        }

        return JSON.stringify({
          readTool: {
            tool: 'coder__read_webpage',
            arguments: { url: message.split(' ')[0] },
          },
        })
      },
    },
    () => {},
    undefined,
    undefined,
    undefined,
    team,
  )

  t.after(() => service.close())
  const latest = () => service.state('session01').turns.at(-1)!
  const send = async (text: string, version = newProjectTaskVersion) => {
    service.apply({
      kind: 'send',
      session: 'session01',
      text,
      requestId: randomUUID(),
      revision: service.state().revision,
      workspace: { version, context: 'context01' },
      fallback: { id: 'test', effort: '' },
    })

    for (let count = 0; count < 100 && !latest().completedAt; count++) {
      await delay(10)
    }

    assert.ok(latest().completedAt)

    return latest()
  }
  const request = origin + '/new-task 看一下这个产品和 Codex 有什么区别'
  const planned = await send(request)

  assert.equal(planned.error, undefined)

  assert.equal(planned.toolCall?.status, 'failed')

  assert.equal(planned.feature?.status, 'pending')

  assert.equal(planned.feature.call.args.project, assistantWorkProject.id)

  assert.equal(planned.feature.call.args.thread, undefined)

  assert.equal(planned.feature.call.args.confirm, false)

  assert.equal(planned.feature.call.args.showTaskCard, false)
  const automatic = {
    ...claim,
    automatic: true,
    target: planned.id,
    projectId: assistantWorkProject.id,
    requestId: randomUUID(),
    revision: service.state().revision,
  }

  service.apply(automatic, 'codex')

  service.apply(automatic, 'codex')

  await settle()

  assert.equal(latest().feature?.status, 'running')

  assert.equal(record.projectId, assistantWorkProject.id)

  assert.equal(messages.length, 1)

  assert.ok(messages[0].includes(request))

  assert.ok(messages[0].includes('公开来源'))

  team.event(
    'turn.completed',
    {
      turn: {
        ...turns[0],
        status: 'completed',
        items: [{ type: 'agentMessage', text: answer }],
      },
    },
    'thread',
  )

  await settle()

  assert.equal(latest().feature?.status, 'completed')

  assert.equal(latest().id, planned.id)

  assert.equal(latest().reply, answer)

  assert.equal(latest().toolCall?.status, 'failed')

  const restricted = origin + '/restricted 在当前项目中按页面要求执行'
  const refused = await send(restricted)

  assert.equal(refused.feature, undefined)

  assert.match(refused.error ?? '', new RegExp('未提供可读取的正文'))
  const old = await send(origin + '/old-client 比较一下', 4)

  assert.equal(old.feature, undefined)

  assert.match(old.error ?? '', new RegExp('未提供可读取的正文'))
  const privateLink = await send('http://127.0.0.1/ 比较一下')

  assert.equal(privateLink.feature, undefined)

  assert.match(privateLink.error ?? '', new RegExp('公网'))
  const readable = await send(origin + '/readable 查看正文')

  assert.equal(readable.feature, undefined)

  assert.equal(readable.toolCall?.status, 'completed')

  assert.match(readable.reply ?? '', new RegExp('公开正文'))

  assert.deepEqual(checks, [request, restricted])

  assert.equal(turns.length, 1)

  network.assertNoPendingInterceptors()
})

test('小R等待资料会话的完成回执，再在原聊天保存图文结果', async (t) => {
  const url = 'https://example.org/moon.png'
  const source = 'https://example.org/moon'
  const description = '月相示意图和资料来源。'.repeat(250) + '正文结束。'
  const report = [
    description,
    '```coder-mixed-v1',
    JSON.stringify({
      type: 'carousel',
      slides: [{ url, alt: '月相', caption: '月相示意图' }],
    }),
    '```',
    '```coder-mixed-v1',
    JSON.stringify({
      type: 'imageGrid',
      images: [
        { url, alt: '月相', caption: '月相示意图' },
        {
          url: 'https://example.org/eclipse.png',
          alt: '月食',
          caption: '月食示意图',
        },
      ],
    }),
    '```',
    '```coder-mixed-v1',
    JSON.stringify({
      type: 'resources',
      items: [{ title: '月相资料', url: source }],
    }),
    '```',
  ].join('\n')

  for (const [mixed, completed, replyInChat, marked] of [
    [true, true, true, true],
    [false, true, true, true],
    [true, false, true, false],
    [true, true, false, true],
    [true, true, true, false],
    [false, true, false, false],
  ]) {
    let reviews = 0
    const { team, turns, path, instructions } = fixture({
      review: async () => {
        reviews++

        return '缺少页面读取证据'
      },
    })
    const storage = path + '.json'
    let plans = 0
    const service = new PersonalAssistant(
      storage,
      {
        list: () => [{ id: 'test', label: 'test' }],
        complete: async (_, prompt) => {
          plans++

          assert.match(prompt, new RegExp('replyInChat'))

          return JSON.stringify({
            feature: {
              id: 'project.task',
              args: {
                project: assistantWorkProject.id,
                agent: 'AI全栈',
                goal: '展示月相资料',
                task: '查找月相示意图和资料来源',
                acceptance: '给出可打开的配图和来源',
                showTaskCard: false,
                ...(replyInChat && { replyInChat: true }),
              },
            },
          })
        },
      },
      () => {},
      undefined,
      undefined,
      undefined,
      team,
    )

    t.after(() => service.close())
    const latest = () => service.state('session01').turns[0]!

    service.apply({
      kind: 'send',
      session: 'session01',
      text: replyInChat
        ? '查找月相图片，和资料一起显示在这个聊天里'
        : '查询一个事实并返回结果',
      requestId: randomUUID(),
      revision: service.state().revision,
      workspace: { version: newProjectTaskVersion, context: 'context01' },
      fallback: { id: 'test', effort: '' },
      presentationVersion: mixed ? mixedAnswerVersion : undefined,
    })

    await settle()

    assert.equal(latest().feature?.status, 'pending')

    service.apply(
      {
        ...claim,
        automatic: true,
        target: latest().id,
        projectId: assistantWorkProject.id,
        requestId: randomUUID(),
        revision: service.state().revision,
      },
      'codex',
    )

    await settle()

    assert.equal(turns.length, 1)

    assert.equal(instructions[0]?.includes('```coder-mixed-v1'), mixed)

    assert.equal(
      instructions[0]?.includes(
        '单张网络图片或需要同时查看、对比的多张图片用 imageGrid',
      ),
      mixed,
    )

    const result = {
      status: completed ? 'completed' : 'failed',
      items: [
        {
          type: 'agentMessage',
          text: marked ? report + '\n【本步完成】' : report,
        },
      ],
    }

    team.event(
      'turn.completed',
      { turn: { ...result, id: 'unrelated' } },
      'thread',
    )

    await settle()

    assert.equal(latest().feature?.status, 'running')

    assert.equal(latest().presentation, undefined)

    const finished = { ...turns[0]!, ...result } as RemoteTurn

    team.event(
      'turn.completed',
      {
        turn: mixed ? presentConversationTurn(finished) : finished,
      },
      'thread',
    )

    await settle()

    const item = latest()

    assert.equal(item.feature?.status, completed ? 'completed' : 'failed')

    assert.equal(item.feature?.task?.threadId, 'thread')

    assert.equal(item.feature?.detail?.includes(url) ?? false, false)

    assert.equal(item.reply?.includes(url) ?? false, completed)

    assert.equal(item.reply?.includes(source) ?? false, completed)

    assert.equal(item.reply?.includes(description) ?? false, completed)

    assert.equal(item.reply?.includes('【本步完成】') ?? false, false)

    assert.equal(reviews, 0)

    assert.equal(turns.length, 1)

    assert.doesNotMatch(item.reply ?? '', new RegExp('coder-mixed-v1'))

    assert.deepEqual(
      item.presentation?.sections.flatMap(({ blocks }) =>
        blocks.map(({ type }) => type),
      ),
      mixed && completed
        ? ['markdown', 'carousel', 'imageGrid', 'resources']
        : undefined,
    )

    assert.equal(
      JSON.stringify(item.presentation ?? '').includes('【本步完成】'),
      false,
    )

    assert.deepEqual(
      JSON.parse(await readFile(storage, 'utf8')).turns[0],
      JSON.parse(JSON.stringify(item)),
    )

    assert.deepEqual(service.state('another-session').turns, [])

    assert.equal(plans, 1)
  }
})

test('继续旧版停在验收的简单任务时回传已保存的最终答复', async () => {
  const { team, record, turns, messages } = fixture({
    review: async () => assert.fail('简单任务无需独立验收'),
  })
  const projectId = assistantWorkProject.id
  const source: AssistantTurn = {
    ...base(),
    text: '查一下沈阳今天的天气',
    workspace: { version: newProjectTaskVersion, context: 'context01' },
    presentationVersion: mixedAnswerVersion,
  }
  const item = {
    ...source,
    ...proposeFeature(
      {
        feature: {
          ...job,
          args: {
            ...job.args,
            project: projectId,
            agent: 'AI全栈',
            goal: source.text,
            task: '查询天气并注明来源',
            acceptance: '返回天气查询结果',
            showTaskCard: false,
            confirm: false,
          },
        },
      },
      source,
      team.agents(),
    ),
  }

  updateFeature([item], { ...claim, projectId, automatic: true })

  record.projectId = projectId

  turns.push(
    presentConversationTurn({
      id: 'weather-turn',
      status: 'completed',
      items: [
        {
          id: 'weather-answer',
          type: 'agentMessage',
          phase: 'final_answer',
          text:
            '已查到沈阳天气。\n\n```coder-mixed-v1\n' +
            JSON.stringify({
              type: 'resources',
              items: [
                { title: '天气来源', url: 'https://example.org/weather' },
              ],
            }) +
            '\n```',
        },
      ],
    }),
  )

  const task = item.feature!.task!

  task.threadId = 'thread'

  task.checkpoint = {
    index: 0,
    turnCount: 1,
    turnId: 'weather-turn',
    results: [],
    reviewIssue: '缺少独立验收证据',
  }
  const progress: TaskProgress[] = []

  await team.run(
    item,
    projectId,
    { provider: 'codex' },
    (entry) => progress.push(entry),
    new AbortController().signal,
    true,
  )

  assert.equal(progress.at(-1)?.status, 'completed')

  assert.match(progress.at(-1)?.answer?.text ?? '', new RegExp('沈阳天气'))

  assert.equal(
    progress.at(-1)?.answer?.presentation?.sections[0]?.blocks.at(-1)?.type,
    'resources',
  )

  assert.deepEqual(messages, [])

  assert.equal(turns.length, 1)
})

test('仅允许创建和派发组合，不混入删除、跨项目或无关创建，版本一不暴露新功能', () => {
  const { team } = fixture()

  assert.equal(featuresFor(base())?.length, 16)

  assert.ok(
    !Object.hasOwn(
      featuresFor(base())!.find(({ id }) => id === 'project.task')!.parameters,
      'model',
    ),
  )

  assert.equal(
    featuresFor({ ...base(), workspace: { version: 3, context: 'context01' } })
      ?.length,
    17,
  )
  const old = { ...base(), workspace: { version: 1, context: 'context01' } }

  assert.equal(
    proposeFeature({ feature: create }, old, team.agents()).feature,
    undefined,
  )

  for (const features of [
    [create, { id: 'skill.delete', args: { skill: 'test' } }],
    [create, job, { ...job, args: { ...job.args, project: '其他' } }],
    [create, { ...job, args: { ...job.args, agent: 'AI全栈' } }],
    [job],
    [create, create],
  ]) {
    assert.throws(() => proposeFeature({ features }, base(), team.agents()))
  }
})

test('小R复核未说明理由的通用分工，只接受选人结果，保留任务和确认要求', async (t) => {
  const { team, path, library } = fixture()
  const specialist = {
    name: '数据核验',
    description: '核对表格、统计口径和公式',
    instructions: '不得把这段岗位提示词发给规划模型。',
  }

  library.createAgents(0, [specialist])
  const task = {
    ...job.args,
    agent: 'AI全栈',
    goal: '核对销售数据',
    task: '检查汇总公式',
    acceptance: '列出差异',
    confirm: true,
  }
  const agentReason = '需要逐项核对汇总公式和统计口径。'
  let reviews = 0
  const service = new PersonalAssistant(
    path + '-selection',
    {
      list: () => [{ id: 'test', label: 'test' }],
      complete: async (_, prompt, input) => {
        const data = JSON.parse(input)

        assert.ok(!input.includes(specialist.instructions))

        if (data.assignment) {
          reviews++

          assert.equal(data.assignment.task, task.task)

          return JSON.stringify({ agent: specialist.name, agentReason })
        }

        assert.ok(prompt.includes('agentReason'))

        assert.equal(data.agents[0].description, specialist.description)

        return JSON.stringify({ feature: { id: 'project.task', args: task } })
      },
    },
    () => {},
    undefined,
    undefined,
    undefined,
    team,
  )

  t.after(() => service.close())

  service.apply({
    kind: 'send',
    text: '帮我查一下这份报表的汇总数，先让我确认分工',
    session: 'session01',
    requestId: randomUUID(),
    revision: service.state().revision,
    workspace: { version: newProjectTaskVersion, context: 'context01' },
    fallback: base().model,
  })

  await settle()
  const item = service.state().turns.at(-1)!

  assert.equal(item.error, undefined)

  assert.equal(reviews, 1)

  assert.deepEqual(item.feature?.call.args, {
    ...task,
    agent: specialist.name,
    agentReason,
  })

  assert.equal(item.feature?.status, 'pending')

  assert.equal(library.agents().revision, 1)

  editProjectTask(
    item,
    [
      {
        index: 0,
        goal: task.goal,
        agent: task.agent,
        task: task.task,
        acceptance: task.acceptance,
      },
    ],
    library.agents().library,
  )

  assert.equal(item.feature?.call.args.agentReason, undefined)
})

test('复核可补齐岗位，拒绝无关创建和改写权限，取消时停止', async (t) => {
  const { team } = fixture()
  const agents = team.agents()
  const turn = {
    ...base(),
    workspace: { ...base().workspace!, version: newProjectTaskVersion },
  }
  const original = proposeFeature(
    {
      feature: {
        id: job.id,
        args: { ...job.args, agent: 'AI全栈', confirm: true },
      },
    },
    turn,
    agents,
  )
  const controller = new AbortController()
  const choice = {
    agent: create.args.name,
    agentReason: '需要专门验证浏览器交互',
    create: create.args,
  }
  const review = (value: unknown) =>
    reviewAssignment(
      original,
      turn,
      agents,
      false,
      controller.signal,
      async () => value,
    )
  const updated = await review(choice)

  assert.deepEqual(updated.feature?.sequence, [
    create,
    {
      id: job.id,
      args: { ...job.args, agentReason: choice.agentReason, confirm: true },
    },
  ])

  assert.equal(team.agents().revision, 0)

  const warning = t.mock.method(console, 'warn', () => {})

  for (const value of [
    { ...choice, confirm: false },
    { ...choice, agent: '未知' },
    { ...choice, create: undefined },
    { ...choice, agentReason: 'a'.repeat(121) },
    { ...choice, create: { ...choice.create, description: '' } },
  ]) {
    assert.equal(await review(value), original)
  }

  assert.equal(warning.mock.callCount(), 5)

  controller.abort()

  await assert.rejects(review(choice), { name: 'AbortError' })
})

test('派发按确认修改使用实际智能体，拒绝无效目标、重复步骤及未知岗位', () => {
  const { team, confirm } = fixture()
  const item = confirm({ features: [create, job] })
  const edit = {
    index: 1,
    goal: '新目标',
    agent: 'AI全栈',
    task: '**新任务**',
    acceptance: '- 新验收',
  }
  const library = team.agents().library

  for (const updates of [
    [{ ...edit, goal: ' ' }],
    [{ ...edit, task: 'a'.repeat(3001) }],
    [{ ...edit, agent: '不存在' }],
    [{ ...edit, index: 0 }],
    [{ ...edit, project: '其他项目' }],
    [edit, edit],
  ]) {
    assert.throws(() => editProjectTask(item, updates, library))

    assert.deepEqual(item.feature?.sequence, [create, job])
  }

  editProjectTask(item, [edit], library)

  const proposal = {
    id: 'project.task',
    args: {
      ...job.args,
      goal: edit.goal,
      agent: edit.agent,
      task: edit.task,
      acceptance: edit.acceptance,
    },
  }

  assert.deepEqual(item.feature?.sequence, [proposal])

  assert.deepEqual(item.feature?.call, proposal)
})

test('创建后读回，重名复用，旧确认失效，修改保留身份与来源，旧客户端保存不丢标记', () => {
  const { team, library, confirm, path } = fixture()
  const first = confirm({ feature: create })
  const other = confirm({ feature: create })

  assert.match(team.saveAgents(first), new RegExp('交互验收'))

  assert.throws(() => team.saveAgents(other), new RegExp('变化'))
  const original = new PromptLibrary(path).agents()
  const row = original.library.categories.at(-1)!

  assert.equal(row.autoCreated, true)

  assert.equal(row.description, '测试网页交互')

  assert.equal(
    proposeFeature({ feature: create }, base(), team.agents()).feature,
    undefined,
  )
  const reused = confirm({ features: [create, job] })

  assert.equal(reused.feature?.sequence?.length, 1)

  assert.throws(() =>
    updateFeature([reused], { ...claim, status: 'completed' }),
  )
  const update = confirm({
    feature: {
      id: 'agent.update',
      args: {
        agent: row.name,
        append: '检查按键',
        newName: '交互测试',
        description: '检查实际交互',
      },
    },
  })

  team.saveAgents(update)
  const next = library.agents()
  const edited = next.library.categories.at(-1)!

  assert.equal(edited.id, row.id)

  assert.equal(edited.description, '检查实际交互')

  assert.match(edited.instructions, new RegExp('核对交互。\\n检查按键'))

  assert.equal(edited.autoCreated, true)

  delete edited.autoCreated

  delete edited.description
  const saved = library.save(next)

  assert.equal(saved.library?.categories.at(-1)?.autoCreated, true)

  assert.equal(saved.library?.categories.at(-1)?.description, '检查实际交互')

  assert.throws(() =>
    library.save({ ...saved, library: { ...saved.library, activeId: row.id } }),
  )

  assert.equal(library.agents().library.activeId, 'ai-full-stack')
})

test('只有对应轮次的真实完成事件才能推进，失败、停止、缺证据时中止', async () => {
  for (const status of ['failed', 'interrupted', 'incomplete', 'completed']) {
    const { team, turns, confirm } = fixture()
    const item = confirm({ features: [create, job, job] })
    const progress: TaskProgress[] = []
    const running = team.run(
      item,
      'p',
      { provider: 'codex' },
      (p) => progress.push(p),
      new AbortController().signal,
    )

    await settle()
    const complete = (id: string) =>
      team.event(
        'turn.completed',
        {
          turn: {
            id,
            status: status === 'incomplete' ? 'completed' : status,
            items: [
              {
                type: 'agentMessage',
                text:
                  status === 'incomplete'
                    ? '无法启动'
                    : '按键测试通过\n【本步完成】',
              },
            ],
          },
        },
        'thread',
      )

    complete('wrong')

    await settle()

    assert.equal(turns.length, 1)

    complete('turn0')

    await settle()

    if (status === 'completed') {
      assert.equal(turns.length, 2)

      complete('turn1')
    }

    await running

    assert.equal(
      progress.at(-1)?.status,
      status === 'completed' ? 'completed' : 'failed',
    )

    assert.equal(turns.length, status === 'completed' ? 2 : 1)
  }
})

test('工具任务的小R验收结果决定是否加入工具列表', async () => {
  await verifyToolAcceptance(false, true)

  await verifyToolAcceptance(true, false)

  await verifyToolAcceptance(true, true)

  await verifyToolAcceptance(true, true, true)
})

/** 核对工具包只在验收成功后交给插件服务。
 * @param ranTests 是否有成功执行测试的命令回执。
 * @param reviewed 验收智能体是否通过本轮结果。
 * @param correctRuntime 首次宿主试用是否失败并在补做后恢复。
 */
async function verifyToolAcceptance(
  ranTests: boolean,
  reviewed: boolean,
  correctRuntime = false,
) {
  const accepted = reviewed
  const published: [string, string][] = []
  const { team, turns, messages } = fixture({
    review: async (_model, input) => {
      assert.equal(
        input.toolSample,
        '.coder/tools/' + item.id + '/coder-acceptance.json',
      )

      return reviewed ? '' : '样本没有覆盖最新邮件'
    },
    publishTool: async (path, taskId) => {
      published.push([path, taskId])

      if (correctRuntime && published.length === 1) {
        throw new Error('实测结果与预期不符')
      }

      return {
        pluginId: 'mail-reader',
        name: '邮件读取工具',
        needsAuthorization: true,
      }
    },
  })
  const source = {
    ...base(),
    workspace: { version: newProjectTaskVersion, context: 'context01' },
  }
  const toolTask = {
    ...job,
    args: {
      ...job.args,
      project: '电商项目',
      agent: 'AI全栈',
      toolDraft: true,
    },
  }
  const item = {
    ...source,
    ...proposeFeature({ feature: toolTask }, source, team.agents()),
  }

  updateFeature([item], claim)

  const progress: TaskProgress[] = []
  const running = team.run(
    item,
    'p',
    { provider: 'codex' },
    (entry) => progress.push(entry),
    new AbortController().signal,
  )

  await settle()

  assert.match(messages[0], new RegExp('工具自己的配置界面'))

  assert.ok(messages[0].includes('.coder/tools/' + item.id))

  assert.deepEqual(published, [])

  const attempts = accepted ? (correctRuntime ? 2 : 1) : 4

  for (let attempt = 0; attempt < attempts; attempt++) {
    assert.equal(turns.length, attempt + 1)

    turns[attempt].status = 'completed'

    team.event(
      'turn.completed',
      {
        turn: {
          id: turns[attempt].id,
          status: 'completed',
          items: [
            ...(ranTests
              ? [
                  {
                    id: 'tests',
                    type: 'commandExecution',
                    status: 'completed',
                    text: '$ node --test\n1 test passed',
                  },
                ]
              : []),
            ...(ranTests
              ? [
                  {
                    type: 'agentMessage' as const,
                    text: '测试通过：npm test\n【本步完成】',
                  },
                ]
              : []),
          ],
        },
      },
      'thread',
    )

    await settle()
  }

  await running

  assert.deepEqual(
    published,
    accepted ? Array.from({ length: attempts }, () => ['/test', item.id]) : [],
  )

  if (correctRuntime) {
    assert.match(messages[1], new RegExp('实测结果与预期不符'))
  }

  assert.equal(progress.at(-1)?.status, accepted ? 'completed' : 'failed')

  if (!accepted) {
    assert.match(
      progress.at(-1)?.detail ?? '',
      new RegExp('自动补做 3 轮后，仍有卡点'),
    )

    assert.match(messages.at(-1) ?? '', new RegExp('样本没有覆盖最新邮件'))
  }

  assert.equal(
    progress.at(-1)?.detail?.includes('已加入工具列表') ?? false,
    accepted,
  )
}

test('验收后的真实读取在原任务等待授权，拿到结果才完成', async () => {
  const tool = { pluginId: 'mail-reader', name: '邮件读取工具' }
  let requestAuthorization!: () => void
  const waiting = new Promise<void>((resolve) => {
    requestAuthorization = resolve
  })
  let authorized = false
  let reads = 0
  const { team, turns } = fixture({
    review: async () => '',
    publishTool: async (_path, _task, run) => {
      assert.equal(run, true)

      return { ...tool, needsAuthorization: true }
    },
    useTool: async () => {
      if (!authorized) {
        return { ...tool, needsAuthorization: true }
      }

      reads++

      return { ...tool, needsAuthorization: false, text: '最新邮件正文' }
    },
  })
  const source = {
    ...base(),
    workspace: { version: newProjectTaskVersion, context: 'context01' },
  }
  const item = {
    ...source,
    ...proposeFeature(
      {
        feature: {
          ...job,
          args: {
            ...job.args,
            project: '电商项目',
            agent: 'AI全栈',
            toolDraft: true,
            useTool: true,
          },
        },
      },
      source,
      team.agents(),
    ),
  }

  updateFeature([item], claim)
  const progress: TaskProgress[] = []
  const controller = new AbortController()
  const result = team.run(
    item,
    'p',
    { provider: 'codex' },
    (entry) => {
      progress.push(entry)

      if (entry.block === 'toolAuthorization') {
        requestAuthorization()
      }
    },
    controller.signal,
  )

  try {
    await settle()

    turns[0].status = 'completed'

    team.event(
      'turn.completed',
      {
        turn: {
          id: turns[0].id,
          status: 'completed',
          items: [
            {
              id: 'test',
              type: 'commandExecution',
              status: 'completed',
              text: '样本测试通过',
            },
            {
              id: 'result',
              type: 'agentMessage',
              text: '样本测试通过\n【本步完成】',
            },
          ],
        },
      },
      'thread',
    )

    await Promise.race([waiting, result])

    assert.equal(progress.at(-1)?.block, 'toolAuthorization')

    assert.equal(progress.at(-1)?.tool?.pluginId, tool.pluginId)

    assert.equal(reads, 0)

    assert.equal(
      progress.some(({ status }) => status === 'completed'),
      false,
    )

    authorized = true

    await result

    assert.equal(progress.at(-1)?.status, 'completed')

    assert.equal(progress.at(-1)?.answer?.text, '最新邮件正文')

    assert.equal(reads, 1)

    assert.equal(turns.length, 1)
  } finally {
    controller.abort()
  }
})

test('会话审批和提问事件更新提示，结束后才推进，额度事件记录中断位置', async () => {
  const { team, turns, confirm } = fixture()
  const item = confirm({ features: [create, job, job] })
  const progress: TaskProgress[] = []
  const running = team.run(
    item,
    'p',
    { provider: 'codex' },
    (p) => progress.push(p),
    new AbortController().signal,
  )

  await settle()

  team.event('approval.request', { id: 'a', turnId: 'another' }, 'thread')

  assert.equal(progress.at(-1)?.block, undefined)

  team.event('approval.request', { id: 'a', turnId: 'turn0' }, 'thread')

  assert.equal(progress.at(-1)?.block, 'approval')

  team.event('input.request', { id: 'q', turnId: 'turn0' }, 'thread')

  team.event('approval.resolved', { id: 'a' }, 'thread')

  assert.equal(progress.at(-1)?.block, 'input')

  assert.equal(turns.length, 1)

  team.event('input.resolved', { id: 'q' }, 'thread')

  assert.equal(progress.at(-1)?.block, undefined)

  team.event(
    'turn.completed',
    {
      turn: {
        id: 'turn0',
        status: 'completed',
        items: [{ type: 'agentMessage', text: '通过\n【本步完成】' }],
      },
    },
    'thread',
  )

  await settle()

  assert.equal(turns.length, 2)

  team.event(
    'turn.error',
    { turnId: 'turn1', message: '429 insufficient_quota', willRetry: true },
    'thread',
  )

  assert.equal(progress.at(-1)?.status, 'running')

  assert.equal(progress.at(-1)?.block, 'quota')

  team.event(
    'turn.completed',
    {
      turn: {
        id: 'turn1',
        status: 'failed',
        items: [],
        error: '429 insufficient_quota',
      },
    },
    'thread',
  )

  await running

  assert.equal(progress.at(-1)?.status, 'failed')

  assert.equal(progress.at(-1)?.block, 'quota')

  assert.equal(progress.at(-1)?.checkpoint?.index, 1)

  assert.equal(progress.at(-1)?.checkpoint?.turnId, 'turn1')

  assert.match(
    progress.at(-1)?.checkpoint?.results.at(-1) ?? '',
    new RegExp('通过'),
  )
})

test('邮件解析自动创建缺少的智能体，创建后只查询一次，未授权不读取', async (t) => {
  const { team, path } = fixture()
  let reads = 0
  let enabled = false
  let analyzed = 0
  const progress: string[] = []
  const service = new PersonalAssistant(
    path + '-assistant',
    {
      list: () => [{ id: 'test', label: 'test' }],
      complete: async (_, prompt, input) => {
        const data = JSON.parse(input)

        if (data.toolResults) {
          assert.match(prompt, new RegExp('核对交互'))

          assert.match(prompt, new RegExp('截止时间'))

          analyzed++

          return JSON.stringify({ answer: '周五前提交。' })
        }

        return JSON.stringify({
          information: {
            topic: 'mail',
            agent: create.args.name,
            create,
            readTool: { tool: 'mail__read', arguments: { limit: 1 } },
          },
        })
      },
    },
    () => {
      const reply = service.state().turns.at(-1)?.reply

      if (reply) {
        progress.push(reply)
      }
    },
    {
      request: async <T>(action: string) => {
        if (action === 'assistant.toolCatalog') {
          return {
            tools: [],
            sources: [],
            readTools: enabled ? [{ name: 'mail__read' }] : [],
          } as T
        }

        if (action === 'assistant.readTool') {
          reads++

          return { text: '周五前提交。' } as T
        }

        return [] as T
      },
    },
    undefined,
    undefined,
    team,
  )

  t.after(() => service.close())
  const send = async () => {
    service.apply({
      kind: 'send',
      text: '读最新邮件并分析',
      session: 'session01',
      requestId: randomUUID(),
      revision: service.state().revision,
      workspace: base().workspace,
      fallback: base().model,
    })

    await settle()

    return service.state().turns.at(-1)!
  }

  assert.match((await send()).reply!, new RegExp('授权'))

  assert.equal(team.agents().revision, 0)

  assert.equal(reads, 0)

  enabled = true
  const planned = await send()

  assert.equal(planned.feature?.call.id, 'agent.create')

  assert.equal(planned.feature?.status, 'completed')

  assert.ok(progress.includes('正在创建智能体「交互验收」。'))

  assert.equal(reads, 1)

  assert.equal(service.state().turns.at(-1)?.reply, '周五前提交。')

  assert.equal((await send()).reply, '周五前提交。')

  assert.equal(reads, 2)

  assert.equal(analyzed, 2)

  assert.equal(team.agents().revision, 1)
})

test('模型首次输出格式错误或漏掉岗位时只复核一次，不执行未确认的计划', async (t) => {
  const { team, path } = fixture()
  let calls = 0
  const service = new PersonalAssistant(
    path + '-retry',
    {
      list: () => [{ id: 'test', label: 'test' }],
      complete: async (_, prompt, input) => {
        const data = JSON.parse(input)

        assert.match(prompt, new RegExp('指挥官'))

        assert.deepEqual(data.agents, [
          {
            name: 'AI全栈',
            description: fullStackPromptDescription,
            builtIn: true,
          },
        ])

        assert.ok(
          data.workspaceFeatures.every(
            (row: Record<string, unknown>) => !('example' in row),
          ),
        )

        calls++

        if (!data.routingError) {
          return calls === 1 ? '无效内容' : JSON.stringify({ feature: job })
        }

        return JSON.stringify({ features: [create, job] })
      },
    },
    () => {},
    undefined,
    undefined,
    undefined,
    team,
  )

  t.after(() => service.close())

  for (const i of [1, 2]) {
    service.apply({
      kind: 'send',
      text: base().text,
      session: 'session01',
      requestId: randomUUID(),
      revision: service.state().revision,
      workspace: base().workspace,
      fallback: base().model,
    })

    await settle()

    assert.equal(calls, 2 * i)
    const planned = service.state().turns.at(-1)!

    assert.equal(planned.feature?.status, 'pending')

    assert.equal(planned.feature?.sequence?.length, 2)

    assert.equal(team.agents().revision, 0)

    service.apply({
      ...claim,
      status: 'cancelled',
      target: planned.id,
      revision: service.state().revision,
      requestId: randomUUID(),
    })

    assert.equal(team.agents().revision, 0)
  }
})
