import assert from 'node:assert/strict'
import test from 'node:test'
import {
  alternativeModel,
  automaticCalls,
  automaticProvider,
  needsCompaction,
  quotaExhausted,
  resolutionNote,
} from '../src/automation'
import { changedGroup } from '../src/settings'
import {
  isSimpleWorkspaceTask,
  parseWorkspaceCall,
  workspaceFeaturesFor,
} from '../src/workspace'

test('未返回 confirm 时，列举桌面文件的禁止事项不触发确认', () => {
  const message = '看一下   本地电脑桌面上有哪些 pdf'
  const query = {
    id: 'project.task',
    args: {
      project: 'assistant-workspace',
      goal: '列出本机桌面上所有 PDF 文件',
      task: '只做读取和列举，不打开、不修改、不移动、不删除任何文件。返回文件名和大小。',
      showTaskCard: false,
    },
  }

  assert.ok(isSimpleWorkspaceTask([query], message))

  assert.ok(automaticCalls([query], '只列出文件，请不要删除或覆盖文件'))

  assert.ok(
    automaticCalls(
      [{ id: 'thread.send', args: { text: '只读，不删除、不上传任何文件' } }],
      message,
    ),
  )

  for (const action of [
    '删除所有 PDF',
    '不得不删除文件',
    '不删除不行',
    '不删除原件，但删除副本',
    '不删除文件，发给客户',
    '不要删除文件，执行 rm test.pdf',
  ]) {
    assert.equal(automaticCalls([query], action), false, action)

    assert.equal(
      automaticCalls(
        [{ ...query, args: { ...query.args, task: action } }],
        message,
      ),
      false,
      action,
    )
  }

  assert.equal(
    automaticCalls(
      [{ ...query, args: { ...query.args, confirm: true } }],
      message,
    ),
    false,
  )
})

test('按模型对实际操作的判断派发，资料、名称与验收描述中的用词不触发确认', () => {
  const query = {
    id: 'project.task',
    args: {
      agent: '部署文档助手',
      task: '查询天气并注明发布时间',
      acceptance: '标注来源和发布时间，覆盖全天',
      confirm: false,
    },
  }

  for (const message of [
    '沈阳市今日天气',
    '查一下支付平台的订阅价格和退款规则',
    '了解系统设置中的重置选项，不要修改',
    '解释删除和覆盖的区别，列出邮件发送记录',
    'Find the published email delivery statistics',
  ]) {
    assert.ok(automaticCalls([query], message))
  }

  assert.ok(
    automaticCalls(
      [
        {
          id: 'thread.send',
          args: { text: '分析上传失败的原因', confirm: false },
        },
      ],
      '分析上传失败的原因',
    ),
  )

  const publish = {
    id: 'project.task',
    args: { task: '把结果放到官网上', confirm: true },
  }

  assert.equal(automaticCalls([query, publish], '继续'), false)

  assert.equal(automaticCalls([query], 'git push origin main'), false)

  assert.equal(
    automaticCalls([{ id: 'skill.delete', args: { confirm: false } }], '继续'),
    false,
  )

  assert.equal(
    automaticCalls(
      [{ id: 'project.task', args: { task: '把天气发布到网站' } }],
      '继续',
    ),
    false,
  )
})

test('只有已登记的日常操作可自动执行，检查用户原话和每一步', () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6].map((version) => workspaceFeaturesFor(version)?.length),
    [8, 16, 17, 25, 26, 27],
  )
  const safe = { id: 'thread.send', args: { text: '分析测试结果' } }

  assert.ok(automaticCalls([safe], '继续'))

  assert.ok(
    automaticCalls(
      [
        {
          id: 'project.task',
          args: {
            project: 'assistant-workspace',
            goal: '查询电脑当前内存占用',
            task: '只读查询内存已用量、总量、可用量和占用比例，注明数据来源和读取时间。',
          },
        },
      ],
      '查询这台电脑当前内存占用',
    ),
  )

  assert.ok(
    automaticCalls(
      [
        {
          id: 'project.task',
          args: {
            project: 'assistant-workspace',
            goal: '只读查询当前电脑的实际内存占用情况，不改动任何系统设置或文件。',
            task: '读取当前电脑内存，并注明数据来源。',
            showTaskCard: false,
          },
        },
      ],
      '看一下电脑内存占用',
    ),
  )

  assert.ok(
    automaticCalls([{ id: 'project.list', args: {} }], '当前有哪些项目'),
  )

  for (const message of [
    '删除文件',
    '发给客户',
    '购买订阅',
    '给同事发邮件',
    '修改全局配置',
    'git push',
    'remove old files',
    '付款',
  ]) {
    assert.equal(automaticCalls([safe], message), false)

    assert.equal(
      automaticCalls(
        [safe, { id: 'project.task', args: { task: message } }],
        '继续',
      ),
      false,
    )
  }

  for (const id of [
    'settings.update',
    'skill.delete',
    'agent.update',
    'knowledge.import',
    'unknown',
  ]) {
    assert.equal(automaticCalls([{ id, args: {} }], '继续'), false)
  }

  assert.equal(
    automaticCalls(
      [{ id: safe.id, args: { ...safe.args, confirm: true } }],
      '继续',
    ),
    false,
  )

  assert.ok(
    automaticCalls(
      [{ id: 'settings.read', args: { group: 'workspace' } }],
      '查看全局设置',
    ),
  )

  const agent = { id: 'agent.create', args: { name: '页面验收员' } }
  const skill = { id: 'skill.create', args: { name: 'check-view' } }
  const task = {
    id: 'project.task',
    args: { agent: agent.args.name, skill: skill.args.name },
  }

  assert.equal(automaticCalls([agent, skill, task], '检查页面'), true)

  assert.equal(automaticCalls([agent, skill], '准备分工'), false)

  assert.equal(automaticCalls([agent, skill, task], '验证之后发布'), false)

  assert.equal(automaticProvider('api-1', [{ id: 'api-1' }]), false)

  assert.equal(
    automaticProvider('api-1', [{ id: 'api-1', kind: 'local' }]),
    true,
  )

  assert.equal(automaticProvider('codex2', []), true)

  assert.throws(() => changedGroup({}))

  assert.throws(() => changedGroup({ themeMode: 'light', memory: false }))

  assert.throws(() => changedGroup({ screenshot: true, fingerprint: true }))

  assert.equal(
    changedGroup({ themeMode: 'light', themeColor: 'amber' }),
    'appearance',
  )

  assert.throws(() =>
    parseWorkspaceCall({ id: 'settings.update', args: { password: '不可写' } }),
  )
})

test('仅明确的额度错误换模型，优先同名，不重试旧模型，本地任务不自动上云', () => {
  for (const reason of [
    '429',
    'usage limit',
    '配额已用尽',
    'insufficient_quota',
    '限流',
  ]) {
    assert.ok(quotaExhausted(reason))
  }

  for (const reason of [
    'insufficient permissions',
    '请检查模型额度或网络',
    '401',
    'network offline',
    'context length exceeded',
  ]) {
    assert.equal(quotaExhausted(reason), false)
  }
  const choices = [
    { provider: 'codex', model: 'b' },
    { provider: 'codex2', model: 'a' },
    { provider: 'api-local', model: 'c' },
  ]
  const current = { provider: 'codex', model: 'a' }

  assert.equal(alternativeModel(current, choices, new Set()), choices[1])

  assert.equal(
    alternativeModel(current, choices, new Set(['codex2:a'])),
    choices[2],
  )

  assert.equal(
    alternativeModel(
      { provider: 'api-missing' },
      choices.slice(0, 2),
      new Set(),
    ),
    undefined,
  )

  assert.equal(
    alternativeModel(
      current,
      choices,
      new Set(['codex:b', 'codex2:a', 'api-local:c']),
    ),
    undefined,
  )

  assert.ok(needsCompaction({ usedTokens: 85, contextWindow: 100 }))

  assert.equal(needsCompaction({ usedTokens: 84, contextWindow: 100 }), false)

  assert.equal(needsCompaction({ usedTokens: 100, contextWindow: null }), false)
})

test('经验只收完整且不含敏感信息的排障结论', () => {
  const report =
    '【排障经验】现象：卡顿\n原因：渲染冗余\n解决：消除重复计算\n验证：复测通过'
  const call = parseWorkspaceCall(resolutionNote(report))

  assert.equal(call.id, 'note.add')

  assert.equal(call.args.section, '排障经验')

  for (const proof of [
    '未验证',
    ' ',
    'token: abc',
    'D:\\secret',
    'a@example.net',
    '127.0.0.1',
    'https://example.org',
    'x'.repeat(2000),
  ]) {
    assert.equal(resolutionNote(report.replace('复测通过', proof)), undefined)
  }

  assert.equal(resolutionNote('修好了'), undefined)
})
