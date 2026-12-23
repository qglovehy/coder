import assert from 'node:assert/strict'
import test from 'node:test'
import type { RemoteItem, RemoteTurn } from '@coder/protocol/remote'
import { acpDiff, AcpEvents } from '../src/acp/AcpEvents'
import type { AcpFrame } from '../src/acp/AcpProcess'

/** 收集事件出口的广播记录，便于断言顺序和内容。
 * @param turn 事件转换所写入的当前轮次。
 */
function fixture(turn: RemoteTurn) {
  const emitted: { action: string; payload: AcpFrame }[] = []
  const events = new AcpEvents('thread', turn, (action, payload) => {
    emitted.push({ action, payload })
  })

  return { events, emitted }
}

test('文件 diff 保留末尾换行语义并标注缺失换行', () => {
  assert.equal(
    acpDiff('a.txt', '', 'hello\n'),
    ['--- a.txt', '+++ a.txt', '@@ -0,0 +1,1 @@', '+hello'].join('\n'),
  )

  assert.equal(
    acpDiff('a.txt', 'bye\n', ''),
    ['--- a.txt', '+++ a.txt', '@@ -1,1 +0,0 @@', '-bye'].join('\n'),
  )

  assert.equal(
    acpDiff('a.txt', 'old', 'new'),
    [
      '--- a.txt',
      '+++ a.txt',
      '@@ -1,1 +1,1 @@',
      '-old',
      '\\ No newline at end of file',
      '+new',
      '\\ No newline at end of file',
    ].join('\n'),
  )

  assert.equal(
    acpDiff('a.txt', 'a\nb\n', 'a\nc\n'),
    ['--- a.txt', '+++ a.txt', '@@ -1,2 +1,2 @@', '-a', '-b', '+a', '+c'].join(
      '\n',
    ),
  )
})

test('正文增量按消息标识合并，切换类型或标识时开新条目', () => {
  const turn: RemoteTurn = { id: 'turn-1', status: 'inProgress', items: [] }
  const { events, emitted } = fixture(turn)

  events.receive({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: '你' },
  })

  events.receive({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: '好' },
  })

  assert.equal(turn.items.length, 1)

  assert.equal(turn.items[0].id, 'turn-1-message-0')

  assert.equal(turn.items[0].text, '你好')

  assert.deepEqual(
    emitted.map((entry) => entry.action),
    ['turn.item', 'turn.delta', 'turn.delta'],
  )

  assert.deepEqual(emitted[2].payload, {
    threadId: 'thread',
    turnId: 'turn-1',
    itemId: 'turn-1-message-0',
    type: 'agentMessage',
    delta: '好',
  })

  events.receive({
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text: '想想' },
  })

  assert.equal(turn.items.length, 2)

  assert.equal(turn.items[1].type, 'reasoning')

  events.receive({
    sessionUpdate: 'agent_message_chunk',
    messageId: 'm-9',
    content: { type: 'text', text: '甲' },
  })

  events.receive({
    sessionUpdate: 'agent_message_chunk',
    messageId: 'm-9',
    content: { type: 'text', text: '乙' },
  })

  assert.equal(turn.items.length, 3)

  assert.equal(turn.items[2].id, 'm-9')

  assert.equal(turn.items[2].text, '甲乙')

  events.receive({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'image', data: 'binary' },
  })

  assert.equal(turn.items.length, 3)
})

test('连续正文只切换消息标识时分开存储并向正确条目发送增量', () => {
  const turn: RemoteTurn = {
    id: 'turn-id-switch',
    status: 'inProgress',
    items: [],
  }
  const { events, emitted } = fixture(turn)

  for (const [messageId, text] of [
    ['m-9', '甲'],
    ['m-9', '乙'],
    ['m-10', '丙'],
    ['m-10', '丁'],
  ]) {
    events.receive({
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: { type: 'text', text },
    })
  }

  assert.deepEqual(turn.items, [
    { id: 'm-9', type: 'agentMessage', text: '甲乙' },
    { id: 'm-10', type: 'agentMessage', text: '丙丁' },
  ])

  assert.deepEqual(
    emitted.map(({ action, payload }) =>
      action === 'turn.item'
        ? [action, (payload.item as RemoteItem).id]
        : [action, payload.itemId, payload.delta],
    ),
    [
      ['turn.item', 'm-9'],
      ['turn.delta', 'm-9', '甲'],
      ['turn.delta', 'm-9', '乙'],
      ['turn.item', 'm-10'],
      ['turn.delta', 'm-10', '丙'],
      ['turn.delta', 'm-10', '丁'],
    ],
  )
})

test('工具更新要求标识，命令与文件变更映射为对应条目类型', () => {
  const turn: RemoteTurn = { id: 'turn-2', status: 'inProgress', items: [] }
  const { events, emitted } = fixture(turn)

  events.receive({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: '前缀' },
  })

  assert.throws(
    () => events.receive({ sessionUpdate: 'tool_call' }),
    new RegExp('ACP 工具更新缺少标识'),
  )

  events.receive({
    sessionUpdate: 'tool_call',
    toolCallId: 'call-1',
    kind: 'execute',
    title: 'npm test',
    status: 'in_progress',
  })

  const command = turn.items.find((item) => item.id === 'call-1')

  assert.equal(command?.type, 'commandExecution')

  assert.equal(command?.text, 'npm test')

  assert.equal(command?.status, 'inProgress')

  events.receive({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-1',
    status: 'completed',
    content: [{ type: 'content', content: { type: 'text', text: '全部通过' } }],
  })

  assert.equal(command?.text, '全部通过')

  assert.equal(command?.status, 'completed')

  events.receive({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-1',
    content: [
      { type: 'diff', path: 'src/a.ts', oldText: 'a\n', newText: 'b\n' },
      { type: 'diff', oldText: 'a\n', newText: 'b\n' },
    ],
  })

  assert.equal(command?.type, 'fileChange')

  assert.equal(command?.changes?.length, 1)

  assert.equal(command?.changes?.[0].path, 'src/a.ts')

  assert.match(command?.changes?.[0].diff || '', new RegExp('-a\\n\\+b'))

  events.receive({
    sessionUpdate: 'tool_call',
    toolCallId: 'call-2',
    title: '搜索',
  })

  assert.equal(
    turn.items.find((item) => item.id === 'call-2')?.type,
    'mcpToolCall',
  )

  const emittedItems = emitted
    .filter((entry) => entry.action === 'turn.item')
    .map((entry) => entry.payload.item as RemoteItem)

  assert.deepEqual(emittedItems, [
    { id: 'turn-2-message-0', type: 'agentMessage', text: '' },
    {
      id: 'call-1',
      type: 'commandExecution',
      text: 'npm test',
      status: 'inProgress',
    },
    {
      id: 'call-1',
      type: 'commandExecution',
      text: '全部通过',
      status: 'completed',
    },
    {
      id: 'call-1',
      type: 'fileChange',
      text: '全部通过',
      status: 'completed',
      changes: [{ path: 'src/a.ts', diff: acpDiff('src/a.ts', 'a\n', 'b\n') }],
    },
    { id: 'call-2', type: 'mcpToolCall', text: '搜索' },
  ])

  events.receive({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: '后缀' },
  })

  assert.equal(turn.items.at(-1)?.id, 'turn-2-message-3')
})

test('计划更新复用同一条目并渲染为勾选清单', () => {
  const turn: RemoteTurn = { id: 'turn-3', status: 'inProgress', items: [] }
  const { events } = fixture(turn)

  events.receive({
    sessionUpdate: 'plan',
    entries: [
      { status: 'completed', content: '一步' },
      { status: 'pending', content: '二步' },
    ],
  })

  assert.equal(turn.items.length, 1)

  assert.equal(turn.items[0].id, 'turn-3-plan')

  assert.equal(turn.items[0].type, 'plan')

  assert.equal(turn.items[0].text, '- [x] 一步\n- [ ] 二步')

  events.receive({
    sessionUpdate: 'plan',
    entries: [{ status: 'completed', content: '二步' }],
  })

  assert.equal(turn.items.length, 1)

  assert.equal(turn.items[0].text, '- [x] 二步')

  events.receive({ sessionUpdate: 'plan', entries: 'invalid' })

  assert.equal(turn.items.length, 1)
})
