import assert from 'node:assert/strict'
import test from 'node:test'
import { conversationAnswer } from '@coder/protocol/conversationMixedAnswer'
import { conversationMixedInstruction } from '../src/services/MixedAnswers'

test('混排保留超过 40 行的表格及原有顺序', () => {
  const headers = ['发件人', '主题', '收件时间']
  const rows = Array.from({ length: 164 }, (_, index) => [
    'sender@example.test',
    `邮件 ${index + 1}`,
    '2026-12-17T08:00:00.000Z',
  ])

  for (const count of [40, 41, 80, 164]) {
    const table = { type: 'table', headers, rows: rows.slice(0, count) }
    const reply = conversationAnswer(
      ['## 未读邮件', '```coder-mixed-v1', JSON.stringify(table), '```'].join(
        '\n',
      ),
    )

    assert.deepEqual(reply.presentation?.sections[0]?.blocks[1], {
      ...table,
      citations: [],
    })

    assert.ok(reply.text.includes(`| sender@example.test | 邮件 ${count} |`))
  }
})

test('混排指令提供全部组件的使用场景和可解析示例', () => {
  const types = [
    'toolSteps',
    'reminder',
    'summary',
    'detail',
    'metric',
    'metrics',
    'status',
    'progress',
    'progressSteps',
    'checklist',
    'timeline',
    'comparison',
    'chart',
    'allocation',
    'tabs',
    'accordion',
    'code',
    'workflow',
    'tree',
    'flowchart',
    'link',
    'resources',
    'quote',
    'citation',
    'image',
    'carousel',
    'imageGrid',
    'notice',
    'process',
    'table',
    'steps',
    'list',
  ]
  const prompt = conversationMixedInstruction()

  assert.match(
    prompt,
    new RegExp('有序或无序清单都必须使用 steps 或 list 组件'),
  )

  assert.ok(
    prompt.includes(
      '单张本轮附件用 image，单张网络图片或需要同时查看、对比的多张图片用 imageGrid，明确要逐张浏览时用 carousel',
    ),
  )

  assert.ok(prompt.includes('图片可穿插在说明正文中'))

  const examples = [
    ...prompt.matchAll(
      new RegExp('^([^\\n]+)。\\n\\n示例 JSON：(\\{[^\\n]+\\})$', 'gm'),
    ),
  ]

  assert.equal(examples.length, types.length)

  const output = examples.map(([, , json]) =>
    ['```coder-mixed-v1', json, '```'].join('\n'),
  )
  const reply = conversationAnswer('示例 [1]\n\n' + output.join('\n\n'), [
    {
      id: '本轮ID',
      kind: 'image',
      name: 'photo.png',
      mime: 'image/png',
      size: 1,
    },
  ])
  const blocks = reply.presentation?.sections.flatMap(
    (section) => section.blocks,
  )

  assert.deepEqual(
    blocks?.filter(({ type }) => type !== 'markdown').map(({ type }) => type),
    types,
  )

  assert.doesNotMatch(reply.text, new RegExp('```coder-mixed-v1'))
})
