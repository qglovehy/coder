import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chatConversationRows, chatItemRows } from '../src/services/chatRows'
import type { RemoteInputRequest, RemoteTurn } from '../src/types/protocol'

test('连续操作截图合并为轮播分组，历史恢复保持图片顺序及正文边界', () => {
  const turn: RemoteTurn = {
    id: 'computer',
    status: 'completed',
    items: [
      { id: 'think', type: 'reasoning', text: '检查屏幕' },
      {
        id: 'screenshot',
        type: 'mcpToolCall',
        text: '电脑操作 · 查看电脑屏幕',
        attachments: [
          {
            id: 'image',
            name: '操作截图.jpg',
            kind: 'image',
            mime: 'image/jpeg',
            size: 100,
          },
        ],
      },
      {
        id: 'click',
        type: 'mcpToolCall',
        text: '电脑操作 · 点击',
        attachments: [
          {
            id: 'image2',
            name: '操作截图.jpg',
            kind: 'image',
            mime: 'image/jpeg',
            size: 100,
          },
        ],
      },
      { id: 'reply', type: 'agentMessage', text: '已打开' },
    ],
  }

  const rows = chatItemRows(JSON.parse(JSON.stringify(turn)))

  assert.deepEqual(
    rows.map((row) => row.kind),
    ['activity', 'item'],
  )

  assert.deepEqual(
    rows[0].kind === 'activity' && rows[0].items.map((item) => item.id),
    ['think', 'screenshot', 'click'],
  )

  assert.equal(rows[1].kind === 'item' && rows[1].item.id, 'reply')
})

test('缺少 Array.at 的原生运行环境仍能生成历史及流式消息行', () => {
  const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'at')!
  const turn: RemoteTurn = {
    id: 'legacy',
    status: 'inProgress',
    items: [
      { id: 'user', type: 'userMessage', text: '任务' },
      { id: 'command', type: 'commandExecution', text: '$ command' },
      { id: 'reply', type: 'agentMessage', text: '回复' },
    ],
  }

  try {
    Object.defineProperty(Array.prototype, 'at', {
      ...descriptor,
      value: undefined,
    })

    assert.deepEqual(
      chatItemRows(turn).map((row) => row.kind),
      ['item', 'activity', 'item'],
    )

    turn.items.push({ id: 'guide', type: 'userMessage', text: '继续' })

    assert.equal(chatItemRows(turn).length, 4)

    assert.deepEqual(chatItemRows({ ...turn, items: [] }), [])
  } finally {
    Object.defineProperty(Array.prototype, 'at', descriptor)
  }
})

test('连续命令合并为一行，引导和回复仍保持原来的顺序', () => {
  const turn: RemoteTurn = {
    id: 'turn',
    status: 'inProgress',
    items: [
      { id: 'user', type: 'userMessage', text: '任务' },
      { id: 'one', type: 'commandExecution', text: '$ first\noutput' },
      { id: 'two', type: 'commandExecution', text: '$ second\noutput' },
      { id: 'guide', type: 'userMessage', text: '追加要求' },
      { id: 'three', type: 'commandExecution', text: '$ third\noutput' },
      { id: 'reply', type: 'agentMessage', text: '回复' },
    ],
  }
  const rows = chatItemRows(turn)

  assert.deepEqual(
    rows.map((row) => row.kind),
    ['item', 'activity', 'item', 'activity', 'item'],
  )

  assert.equal(rows[1].kind === 'activity' && rows[1].items.length, 2)

  assert.equal(turn.items.length, 6)
  const firstKey = rows[1].key

  turn.items.splice(3, 0, {
    id: 'extra',
    type: 'commandExecution',
    text: '$ more',
  })

  assert.equal(chatItemRows(turn)[1].key, firstKey)

  assert.notEqual(chatItemRows({ ...turn, id: 'other' })[1].key, firstKey)
})

test('文件变更与相邻执行记录合并，正文和压缩通知保留边界', () => {
  const turn: RemoteTurn = {
    id: 'mixed',
    status: 'inProgress',
    items: [
      { id: 'user', type: 'userMessage', text: '任务' },
      { id: 'think', type: 'reasoning', text: '分析' },
      { id: 'cmd', type: 'commandExecution', text: '$ test' },
      { id: 'search', type: 'webSearch', text: '搜索结果' },
      { id: 'update', type: 'agentMessage', text: '进度说明' },
      { id: 'think2', type: 'reasoning', text: '继续分析' },
      { id: 'files', type: 'fileChange', text: 'diff' },
      { id: 'compact', type: 'contextCompaction', text: '' },
      { id: 'reply', type: 'agentMessage', text: '最终回复' },
    ],
  }
  const rows = chatItemRows(turn)

  assert.deepEqual(
    rows.map((row) => row.kind),
    ['item', 'activity', 'item', 'activity', 'item', 'item'],
  )

  assert.deepEqual(
    rows[1].kind === 'activity' && rows[1].items.map((item) => item.id),
    ['think', 'cmd', 'search'],
  )

  assert.deepEqual(
    rows[3].kind === 'activity' && rows[3].items.map((item) => item.id),
    ['think2', 'files'],
  )

  const firstKey = rows[1].key

  turn.items.splice(4, 0, { id: 'more', type: 'reasoning', text: '更多分析' })

  assert.equal(chatItemRows(turn)[1].key, firstKey)

  assert.equal(turn.items.length, 10)
})

for (const type of ['mcpToolCall', 'toolCall']) {
  test(`${type} 与思考连续合并，流式新增保持分组标识，正文和引导保留边界`, () => {
    const turn: RemoteTurn = {
      id: type,
      status: 'inProgress',
      items: [
        { id: 'user', type: 'userMessage', text: '检查项目' },
        { id: 'read', type, text: 'read_file\n文件内容' },
        { id: 'think', type: 'reasoning', text: '分析文件' },
        { id: 'search', type, text: 'search\n匹配结果' },
        { id: 'reply', type: 'agentMessage', text: '检查结果' },
        { id: 'guide', type: 'userMessage', text: '继续检查' },
        {
          id: 'retry',
          type,
          text: 'run_command\n错误',
          status: 'failed',
        },
        { id: 'files', type: 'fileChange', text: 'diff' },
        { id: 'compact', type: 'contextCompaction', text: '压缩完成' },
      ],
    }
    const rows = chatItemRows(JSON.parse(JSON.stringify(turn)))

    assert.deepEqual(
      rows.map((row) => row.kind),
      ['item', 'activity', 'item', 'item', 'activity', 'item'],
    )

    assert.deepEqual(
      rows[1].kind === 'activity' && rows[1].items.map((item) => item.id),
      ['read', 'think', 'search'],
    )

    turn.items.splice(4, 0, {
      id: 'more',
      type,
      text: 'read_file\n更多内容',
    })
    const updated = chatItemRows(turn)

    assert.equal(updated[1].key, rows[1].key)

    assert.equal(updated[1].kind === 'activity' && updated[1].items.length, 4)

    assert.equal(rows[1].kind === 'activity' && rows[1].items.length, 3)

    assert.equal(turn.items.length, 10)
  })
}

test('文件变更起始的分组在流式追加及历史恢复后保持标识和顺序，不跨任务合并', () => {
  const turn: RemoteTurn = {
    id: 'files',
    status: 'inProgress',
    items: [{ id: 'first', type: 'fileChange', text: 'first diff' }],
  }
  const initial = chatItemRows(turn)

  assert.equal(initial[0].kind, 'activity')

  turn.items.push(
    { id: 'command', type: 'commandExecution', text: '$ test' },
    { id: 'second', type: 'fileChange', text: 'second diff' },
    { id: 'guide', type: 'userMessage', text: '继续' },
    { id: 'third', type: 'fileChange', text: 'third diff' },
  )
  const restored = chatItemRows(JSON.parse(JSON.stringify(turn)))

  assert.equal(restored[0].key, initial[0].key)

  assert.deepEqual(
    restored.map((row) => row.kind),
    ['activity', 'item', 'activity'],
  )

  assert.deepEqual(
    restored[0].kind === 'activity' && restored[0].items.map((item) => item.id),
    ['first', 'command', 'second'],
  )

  assert.notEqual(chatItemRows({ ...turn, id: 'next' })[0].key, initial[0].key)
})

test('相邻任务之间的执行记录合并，正文、问题卡片及状态变化保留边界', () => {
  const first: RemoteTurn = {
    id: 'first',
    status: 'completed',
    items: [
      { id: 'request', type: 'userMessage', text: '检查文件' },
      { id: 'reply', type: 'agentMessage', text: '先查看目录' },
      { id: 'command-one', type: 'commandExecution', text: '$ Get-ChildItem' },
    ],
  }
  const second: RemoteTurn = {
    id: 'second',
    status: 'completed',
    items: [
      { id: 'command-two', type: 'commandExecution', text: '$ Get-Content' },
      { id: 'command-three', type: 'commandExecution', text: '$ rg pattern' },
      { id: 'reply-two', type: 'agentMessage', text: '找到原因' },
    ],
  }
  const rows = chatConversationRows([first, second])
  const activities = rows.filter((row) => row.kind === 'activity')

  assert.equal(activities.length, 1)

  assert.deepEqual(
    activities[0].kind === 'activity' &&
      activities[0].items.map(({ id }) => id),
    ['command-one', 'command-two', 'command-three'],
  )

  const separated = chatConversationRows(
    [first, second],
    [
      {
        id: 'question',
        threadId: 'thread',
        turnId: 'first',
        itemId: 'request',
        questions: [],
      } satisfies RemoteInputRequest,
    ],
  )

  assert.equal(separated.filter((row) => row.kind === 'activity').length, 2)

  const changedStatus = chatConversationRows([
    first,
    { ...second, status: 'inProgress' },
  ])

  assert.equal(changedStatus.filter((row) => row.kind === 'activity').length, 2)
})

test('跨轮执行记录合并保留上一轮错误和知识库引用', () => {
  const first: RemoteTurn = {
    id: 'first',
    status: 'completed',
    items: [{ id: 'one', type: 'commandExecution', text: '检查目录' }],
  }
  const second: RemoteTurn = {
    id: 'second',
    status: 'completed',
    items: [{ id: 'two', type: 'commandExecution', text: '检查文件' }],
  }

  for (const previous of [
    { ...first, status: 'failed' as const, error: '读取文件失败' },
    {
      ...first,
      knowledgeCitations: [
        {
          number: 1,
          id: 'source',
          kind: 'source' as const,
          title: '验收资料',
          date: '2026-12-19',
        },
      ],
    },
  ]) {
    const rows = chatConversationRows([
      previous,
      { ...second, status: previous.status },
    ])
    const footer = rows.find(
      (row) => row.kind === 'footer' && row.turn.id === previous.id,
    )

    assert.ok(footer, '上一轮的错误或引用必须仍有展示入口')

    assert.equal(rows.filter((row) => row.kind === 'activity').length, 2)
  }
})
