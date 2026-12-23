import assert from 'node:assert/strict'
import test from 'node:test'
import { CodexAdapter } from '../src/codex/CodexAdapter'
import { CodexRpcClient } from '../src/codex/CodexRpcClient'

test('会话名称和截断预览中的附件标签不进入标题，无可读名称时使用用户正文', () => {
  const adapter = new CodexAdapter(new CodexRpcClient())
  const polluted = '<coder_attachments>\n[{"id":"file","na...'

  assert.equal(
    adapter.thread(
      { id: 'thread', cwd: '.', preview: '调整模型选择\n' + polluted },
      'project',
    ).name,
    '调整模型选择',
  )

  assert.equal(
    adapter.thread(
      {
        id: 'thread',
        cwd: '.',
        name: polluted,
        turns: [
          {
            id: 'turn',
            status: 'completed',
            items: [
              { id: 'user', type: 'userMessage', text: '修复 header 标题' },
            ],
          },
        ],
      },
      'project',
    ).name,
    '修复 header 标题',
  )
})

test('用户项缺少文本内容块时保留直接正文，存在完整内容块时使用其正文', () => {
  const adapter = new CodexAdapter(new CodexRpcClient())

  for (const content of [undefined, [], [{ type: 'text', text: '' }]]) {
    assert.equal(
      adapter.item({
        id: 'guide',
        type: 'userMessage',
        text: '保留引导\n第二行',
        content,
      }).text,
      '保留引导\n第二行',
    )
  }

  assert.equal(
    adapter.item({
      id: 'guide',
      type: 'userMessage',
      text: '旧内容',
      content: [{ type: 'text', text: '最终内容' }],
    }).text,
    '最终内容',
  )
})

test('活动快照只转换最近一轮正文，首条输入仍决定标题，完整导出不裁剪', (context) => {
  const adapter = new CodexAdapter(new CodexRpcClient())
  const source = {
    id: 'thread',
    cwd: '.',
    turns: Array.from({ length: 1000 }, (_, index) => ({
      id: 'turn-' + index,
      status: 'completed',
      items: [
        { id: 'user-' + index, type: 'userMessage', text: '最初要求 ' + index },
        {
          id: 'answer-' + index,
          type: 'agentMessage',
          text: '正文'.repeat(1000),
        },
      ],
    })),
  }
  const convert = context.mock.method(adapter, 'turn')
  const recent = adapter.thread(source, 'project', true)

  assert.equal(recent.name, '最初要求 0')

  assert.equal(recent.turns.length, 1)

  assert.equal(recent.turns[0].id, 'turn-999')

  assert.equal(convert.mock.callCount(), 1)

  assert.equal(source.turns.length, 1000)

  assert.equal(adapter.thread(source, 'project').turns.length, 1000)
})

test('CLI 文件变更保留结构化 diff 及原协议 move_path，历史压缩项保留类型', () => {
  const adapter = new CodexAdapter(new CodexRpcClient())
  const item = adapter.item({
    id: 'files',
    type: 'fileChange',
    status: 'completed',
    changes: [
      {
        path: 'old.vue',
        kind: { type: 'update', move_path: 'new.vue' },
        diff: '@@ -1 +1 @@\n-before\n+after',
      },
    ],
  })

  assert.deepEqual(item.changes, [
    {
      path: 'old.vue',
      movePath: 'new.vue',
      kind: 'update',
      diff: '@@ -1 +1 @@\n-before\n+after',
    },
  ])

  assert.equal(
    adapter.item({ id: 'compact', type: 'contextCompaction' }).type,
    'contextCompaction',
  )
})
