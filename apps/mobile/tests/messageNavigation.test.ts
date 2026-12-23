import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, reactive } from 'vue'
import { chatItemRows } from '../src/services/chatRows'
import { messageNavigationIndex } from '../src/services/messageNavigation'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'
import type { RemoteTurn } from '../src/types/protocol'

const turn: RemoteTurn = {
  id: 'turn',
  status: 'completed',
  items: [
    { id: 'first', type: 'userMessage', text: '第一个请求' },
    { id: 'reply', type: 'agentMessage', text: '回复' },
    { id: 'steer', type: 'userMessage', text: '追加请求' },
    { id: 'command', type: 'commandExecution', text: '$ test' },
  ],
}

test('视口索引关联当前用户消息及引导，正文、命令和尾部不会回到第一条', () => {
  const rows = [{ key: 'head' }, ...chatItemRows(turn), { key: 'tail' }]
  const index = messageNavigationIndex(rows)

  assert.equal(index.first, JSON.stringify(['turn', 'first']))

  assert.equal(
    index.rows.get(JSON.stringify(['item', 'turn', 'reply'])),
    index.first,
  )

  assert.equal(
    index.rows.get(JSON.stringify(['activity', 'turn', 'command'])),
    JSON.stringify(['turn', 'steer']),
  )

  assert.equal(index.rows.get('tail'), JSON.stringify(['turn', 'steer']))

  assert.equal(messageNavigationIndex([]).first, '')
})

test('真实消息导航仅高亮当前视口条目，点击其他条目保留定位事件', async () => {
  const state = reactive({
    turns: [turn],
    threadId: 'thread',
    activeMessageId: JSON.stringify(['turn', 'first']),
  })
  const selected: string[] = []
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/chat/MessageNavigator.vue',
      import.meta.url,
    ),
    {
      '../../../../components/AppIcon.vue': { render: () => null },
      '../../../../composables/useOutsideDismiss': {
        useOutsideDismiss: () => undefined,
      },
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        ...state,
        onSelect: (turnId: string, itemId: string) =>
          selected.push(turnId + ':' + itemId),
      }),
  })

  app.mount(root)

  assert.match(
    String(
      find(root, (element) => element.props['aria-current'] === 'location')
        ?.props['aria-label'],
    ),
    new RegExp('第一个请求'),
  )

  state.activeMessageId = JSON.stringify(['turn', 'steer'])

  await nextTick()
  const current = find(
    root,
    (element) => element.props['aria-current'] === 'location',
  )!

  assert.match(String(current.props['aria-label']), new RegExp('追加请求'))

  ;(current.props.onClick as () => void)()

  assert.deepEqual(selected, ['turn:steer'])

  app.unmount()
})
