import assert from 'node:assert/strict'
import test from 'node:test'
import type { AssistantTurn } from '@coder/protocol/assistant'
import {
  featuresFor,
  proposeFeature,
  updateFeature,
} from '../src/services/AssistantFeatures'
import {
  workspaceDirectoriesVersion,
  workspaceProjectRenameVersion,
  workspacePermissionsVersion,
  workspaceProjectRemoveVersion,
} from '../../../packages/feature-catalog/src/workspace'

const turn = (): AssistantTurn => ({
  id: 'request123',
  session: 'session123',
  model: { id: 'test', effort: '' },
  text: '在D盘新建项目',
  workspace: { version: 1, context: 'connection1' },
  startedAt: Date.now(),
  completedAt: Date.now(),
})
const plan = {
  feature: { id: 'project.add', args: { name: '演示', path: 'D:' } },
}
const claim = {
  kind: 'feature',
  target: 'request123',
  context: 'connection1',
  status: 'running',
} as const

test('移除已有项目必须由用户确认，缺少项目时只询问目标', () => {
  const previous = turn()
  const input = {
    ...previous,
    text: '移除这个项目 CodeR 测试',
    workspace: {
      ...previous.workspace!,
      version: workspaceProjectRemoveVersion,
    },
  }
  const proposal = {
    feature: { id: 'project.remove', args: { project: 'CodeR 测试' } },
  }
  const record = { ...input, ...proposeFeature(proposal, input) }

  assert.equal(proposeFeature(proposal, previous).feature, undefined)

  assert.deepEqual(record.feature?.call, proposal.feature)

  assert.equal(record.feature?.status, 'pending')

  assert.throws(
    () => updateFeature([record], { ...claim, automatic: true }),
    new RegExp('需要用户确认'),
  )

  assert.equal(record.feature?.status, 'pending')

  updateFeature([record], claim)

  assert.throws(() => updateFeature([record], claim), new RegExp('已处理'))

  const missing = proposeFeature(
    { feature: { id: 'project.remove', args: {} } },
    { ...input, text: '移除一个项目' },
  )

  assert.equal(missing.feature, undefined)

  assert.match(missing.reply, new RegExp('要移除哪个项目'))
})

test('在指定盘新建项目并派发任务只需确认一次', () => {
  const input = {
    ...turn(),
    text: '帮我在 D 盘创建一个游戏项目里面会放各种单机网页小游戏。新建个游戏 叫贪吃蛇',
    workspace: { version: 7, context: 'connection1' },
  }
  const task = {
    id: 'project.task',
    args: {
      project: '网页小游戏',
      agent: 'AI全栈',
      goal: '完成第一个小游戏',
      task: '实现网页贪吃蛇',
      acceptance: '可在浏览器开始游戏',
      showTaskCard: true,
    },
  }
  const agents = {
    revision: 1,
    library: {
      activeId: 'ai-full-stack',
      categories: [
        { id: 'ai-full-stack', name: 'AI全栈', instructions: '开发和验证' },
      ],
    },
  }
  const add = { id: 'project.add', args: { name: '网页小游戏', path: 'D:' } }
  const propose = (features: unknown[]) =>
    proposeFeature({ features }, input, agents)
  const record = { ...input, ...propose([add, task]) }

  assert.deepEqual(record.feature?.sequence, [add, task])

  assert.deepEqual(record.feature?.call, task)

  assert.equal(record.feature?.call.args.showTaskCard, true)

  assert.throws(
    () => updateFeature([record], { ...claim, automatic: true }),
    new RegExp('确认'),
  )

  assert.throws(
    () => updateFeature([record], { ...claim, projectId: 'existing' }),
    new RegExp('项目'),
  )

  updateFeature([record], claim)

  assert.equal(record.feature?.status, 'running')

  assert.equal(record.feature?.task?.projectId, undefined)

  assert.throws(() => updateFeature([record], claim), new RegExp('已处理'))

  for (const features of [
    [task, add],
    [add, add, task],
    [add, { ...task, args: { ...task.args, project: '另一项目' } }],
    [add, { ...task, args: { ...task.args, thread: '当前' } }],
  ]) {
    assert.throws(() => propose(features))
  }

  assert.throws(() =>
    proposeFeature(
      { features: [add, task] },
      { ...input, workspace: { ...input.workspace, version: 6 } },
      agents,
    ),
  )
})

test('项目任务保留智能体决定的任务卡选项并统一多步配置', () => {
  const input = {
    ...turn(),
    workspace: { version: 12, context: 'connection1' },
  }
  const agents = {
    revision: 1,
    library: {
      activeId: 'ai-full-stack',
      categories: [
        { id: 'ai-full-stack', name: 'AI全栈', instructions: '开发和验证' },
      ],
    },
  }
  const task = {
    id: 'project.task',
    args: {
      project: 'assistant-workspace',
      agent: 'AI全栈',
      goal: '查询一项系统信息',
      task: '只读取系统信息并回报结果',
      acceptance: '包含读取结果',
      showTaskCard: false,
    },
  }
  const proposed = proposeFeature({ feature: task }, input, agents)

  assert.equal(proposed.feature?.call.args.showTaskCard, false)

  assert.equal(proposed.feature?.sequence?.[0].args.showTaskCard, false)

  const reviewed = proposeFeature(
    { feature: task },
    { ...input, workspace: { ...input.workspace, review: true } },
    agents,
  )

  assert.equal(reviewed.reply, '已整理任务。')

  const reviewedTask = {
    ...input,
    workspace: { ...input.workspace, review: true },
    ...reviewed,
  }

  updateFeature([reviewedTask], {
    ...claim,
    projectId: 'assistant-workspace',
    automatic: true,
  })

  assert.equal(reviewedTask.feature?.status, 'running')

  const simpleQuery = proposeFeature(
    {
      feature: {
        ...task,
        args: { ...task.args, thread: '当前' },
      },
    },
    { ...input, text: '看一下电脑内存占用' },
    agents,
  )

  assert.equal(simpleQuery.feature?.call.args.thread, undefined)

  assert.equal(simpleQuery.reply, '已整理任务。')

  const visibleName = proposeFeature(
    {
      feature: {
        ...task,
        args: {
          ...task.args,
          project: '小R工作目录',
          acceptance: '返回实际读数，未改动任何系统设置',
        },
      },
    },
    { ...input, text: '看一下内存占用' },
    agents,
  )

  assert.equal(visibleName.feature?.call.args.project, 'assistant-workspace')

  assert.equal(visibleName.reply, '已整理任务。')

  const customName = proposeFeature(
    {
      feature: { ...task, args: { ...task.args, project: '星星助手工作目录' } },
    },
    { ...input, text: '看一下内存占用' },
    agents,
    '星星助手',
  )

  assert.equal(customName.feature?.call.args.project, 'assistant-workspace')

  const namedThread = proposeFeature(
    {
      feature: {
        ...task,
        args: { ...task.args, thread: '当前' },
      },
    },
    { ...input, text: '在当前会话查询电脑内存占用' },
    agents,
  )

  assert.equal(namedThread.feature?.call.args.thread, '当前')

  const complex = proposeFeature(
    {
      features: [
        {
          id: 'agent.create',
          args: {
            name: '核对员',
            description: '核对任务结果',
            instructions: '复核任务交付和验收结果。',
          },
        },
        {
          ...task,
          args: { ...task.args, agent: '核对员', showTaskCard: false },
        },
      ],
    },
    input,
    agents,
  )

  assert.equal(complex.feature?.call.args.showTaskCard, false)

  assert.throws(
    () =>
      proposeFeature(
        {
          features: [
            task,
            {
              ...task,
              args: { ...task.args, knowledge: true },
            },
          ],
        },
        input,
        agents,
      ),
    new RegExp('同一任务要使用同一会话和执行配置'),
  )
})

test('旧客户端不提供清单，拒绝混合计划和自行指定的路径', () => {
  const old = { ...turn(), workspace: undefined }

  assert.equal(featuresFor(old), undefined)

  assert.throws(() => proposeFeature(plan, old), new RegExp('客户端'))

  assert.throws(
    () => proposeFeature({ ...plan, answer: '完成' }, turn()),
    new RegExp('一个操作'),
  )

  assert.deepEqual(
    proposeFeature(plan, { ...turn(), text: '在用户目录新建' }).feature?.call
      .args,
    { name: '演示' },
  )

  assert.equal(featuresFor(turn())?.length, 8)

  assert.equal(proposeFeature(plan, turn()).feature?.call.args.path, 'D:')
})

test('派发任务保存确认卡选择的权限，自动领取和旧清单不能修改权限', () => {
  const task = {
    ...turn(),
    workspace: { version: workspacePermissionsVersion, context: 'connection1' },
    feature: {
      call: {
        id: 'project.task',
        args: {
          project: '演示项目',
          goal: '完成页面',
          agent: 'AI全栈',
          task: '实现页面',
          acceptance: '页面可以打开',
        },
      },
      sequence: [],
      status: 'pending',
    },
  } satisfies AssistantTurn
  const claim = {
    kind: 'feature',
    target: task.id,
    context: task.workspace!.context,
    status: 'running',
    projectId: 'project-1',
    permissionMode: 'ask',
  } as const

  updateFeature([task], claim)

  assert.equal(task.feature?.task?.permissionMode, 'ask')

  const legacy = structuredClone(task)

  legacy.workspace!.version = 9

  legacy.feature!.status = 'pending'

  delete legacy.feature!.task

  assert.throws(() => updateFeature([legacy], claim))

  assert.throws(() =>
    updateFeature([structuredClone(task)], { ...claim, automatic: true }),
  )

  assert.throws(() =>
    updateFeature([structuredClone(task)], {
      ...claim,
      permissionMode: 'invalid' as 'ask',
    }),
  )
})

test('按用户表达决定位置，忽略模型补出的目录', () => {
  for (const path of ['D:', 'D:\\电商项目', 'E:', undefined]) {
    const result = proposeFeature(
      { feature: { id: 'project.add', args: { name: '电商项目', path } } },
      { ...turn(), text: '帮我在 D 盘创建一个电商项目。' },
    )

    assert.deepEqual(result.feature?.call.args, {
      name: '电商项目',
      path: 'D:',
    })
  }
})

test('缺少关键内容时正常提问，不生成待执行操作', () => {
  for (const [id, args, text, question] of [
    [
      'project.add',
      { name: '店铺', path: 'D:' },
      'D 盘或 E 盘建店铺',
      new RegExp('D 盘、E 盘'),
    ],
    [
      'thread.archive',
      { project: '店铺' },
      '归档店铺里的会话',
      new RegExp('归档哪段'),
    ],
    ['thread.open', {}, '打开会话', new RegExp('哪个项目')],
    ['note.add', {}, '记个笔记', new RegExp('什么内容')],
  ] as const) {
    const result = proposeFeature(
      { feature: { id, args } },
      { ...turn(), text },
    )

    assert.equal(result.feature, undefined)

    assert.match(result.reply || '', question)
  }
})

test('保留明确路径，自动补齐项目名和笔记信息', () => {
  const path = 'D:\\Projects\\商店'
  const propose = (id: string, args: Record<string, string>, text: string) =>
    proposeFeature({ feature: { id, args } }, { ...turn(), text }).feature?.call
      .args

  assert.deepEqual(propose('project.add', { path }, '打开 ' + path), {
    name: '新项目',
    path,
  })

  assert.deepEqual(propose('project.add', {}, '创建一个项目'), {
    name: '新项目',
  })

  assert.deepEqual(
    propose('note.add', { markdown: '周五开会' }, '记下周五开会'),
    { title: '周五开会', markdown: '周五开会', section: '随手记' },
  )
})

test('模型误把手动指引或不存在的功能当作操作时不执行', () => {
  for (const id of ['thread.restore', 'invented.action']) {
    const reply = proposeFeature({ feature: { id, args: {} } }, turn())

    assert.equal(reply.feature, undefined)

    assert.match(
      reply.reply || '',
      id === 'thread.restore'
        ? new RegExp('归档会话.*恢复')
        : new RegExp('没有对应的功能'),
    )
  }
})

test('领取只允许一次，禁止错设备、过期、取消后领取和直接伪造完成', () => {
  const record = { ...turn(), ...proposeFeature(plan, turn()) }

  assert.throws(
    () => updateFeature([record], { ...claim, context: 'wrong' }),
    new RegExp('失效'),
  )

  assert.throws(
    () => updateFeature([record], { ...claim, status: 'completed' }),
    new RegExp('已处理'),
  )

  assert.throws(
    () => updateFeature([{ ...record, completedAt: 1 }], claim),
    new RegExp('过期'),
  )
  const cancelled = structuredClone(record)

  updateFeature([cancelled], { ...claim, status: 'cancelled' })

  assert.throws(() => updateFeature([cancelled], claim), new RegExp('已处理'))

  updateFeature([record], claim)

  assert.throws(() => updateFeature([record], claim), new RegExp('已处理'))

  for (const status of ['failed', 'completed', 'cancelled'] as const) {
    const next = structuredClone(record)

    updateFeature([next], { ...claim, status, detail: '结果' })

    assert.equal(next.feature?.status, status)

    assert.equal(next.feature?.detail, '结果')
  }
})

test('加入项目只使用用户的位置线索，确认时只接受本轮列出的目录', () => {
  const location = 'D盘 Project 503....'
  const input = {
    ...turn(),
    text: location + ' 写到项目列表',
    workspace: { version: workspaceDirectoriesVersion, context: 'connection1' },
  }
  const proposal = {
    feature: { id: 'project.register', args: { location } },
  }
  const record = { ...input, ...proposeFeature(proposal, input) }

  assert.deepEqual(record.feature?.call, proposal.feature)

  assert.equal(proposeFeature(proposal, turn()).feature, undefined)

  assert.equal(
    proposeFeature(
      {
        feature: { id: 'project.register', args: { location: 'C:\\其他目录' } },
      },
      input,
    ).feature,
    undefined,
  )

  record.feature!.directories = [
    { name: '503-demo', path: 'D:\\Project\\503-demo' },
  ]
  const select = { ...claim, directoryIndex: 0 }

  assert.throws(
    () => updateFeature([record], claim),
    new RegExp('目录选项无效'),
  )

  assert.throws(
    () => updateFeature([record], { ...select, directoryIndex: 1 }),
    new RegExp('目录选项无效'),
  )

  assert.throws(
    () => updateFeature([record], { ...select, context: 'wrong' }),
    new RegExp('操作已失效'),
  )

  assert.throws(
    () => updateFeature([{ ...record, completedAt: 1 }], select),
    new RegExp('已过期'),
  )

  assert.throws(
    () => updateFeature([record], { ...select, automatic: true }),
    new RegExp('用户确认'),
  )

  const cancelled = structuredClone(record)

  updateFeature([cancelled], { ...claim, status: 'cancelled' })

  assert.throws(() => updateFeature([cancelled], select), new RegExp('已处理'))

  for (const projectName of ['', '   ', '项'.repeat(101), '项目\n名字', 123]) {
    assert.throws(
      () =>
        updateFeature([record], {
          ...select,
          projectName: projectName as string,
        }),
      new RegExp('有效项目名称'),
    )
  }

  assert.equal(record.feature?.status, 'pending')

  const legacy = structuredClone(record)

  updateFeature([legacy], select)

  assert.equal(legacy.feature?.status, 'running')

  updateFeature([record], { ...select, projectName: '我的项目' })

  assert.equal(record.feature?.status, 'running')

  assert.throws(() => updateFeature([record], select), new RegExp('已处理'))

  assert.throws(
    () => updateFeature([record], { ...claim, status: 'completed' }),
    new RegExp('已处理'),
  )
})

test('项目改名先列出用户指定的已登记项目，填写有效名称后才能保存', () => {
  const input = {
    ...turn(),
    text: '把 Coder 项目改名',
    workspace: {
      version: workspaceProjectRenameVersion,
      context: 'connection1',
    },
  }
  const proposal = {
    feature: { id: 'project.rename', args: { project: 'Coder' } },
  }
  const record = { ...input, ...proposeFeature(proposal, input) }

  assert.deepEqual(record.feature?.call, proposal.feature)

  record.feature!.projectsToRename = [
    { id: 'project-coder', name: 'Coder', path: 'D:\\Coder' },
  ]

  const select = {
    ...claim,
    projectId: 'project-coder',
    projectName: 'CodeR 主项目',
  }

  assert.throws(
    () => updateFeature([record], { ...select, projectId: 'project-other' }),
    new RegExp('目录选项无效'),
  )

  for (const projectName of ['', '   ', '项'.repeat(101), '项目\n名称']) {
    assert.throws(
      () => updateFeature([record], { ...select, projectName }),
      new RegExp('有效项目名称'),
    )
  }

  updateFeature([record], select)

  assert.equal(record.feature?.status, 'running')

  assert.equal(record.reply, '正在保存项目名称。')

  assert.throws(() => updateFeature([record], select), new RegExp('已处理'))
})
