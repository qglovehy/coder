import assert from 'node:assert/strict'
import test from 'node:test'
import { conversationTitle } from '@coder/protocol/conversationTitle'

test('会话标题保留技能名和任务文字，兼容已经截断的历史预览', () => {
  const skill =
    '[$side-hustle-test](C:/My Skills (local)/side-hustle-test/SKILL.md)'

  assert.equal(
    conversationTitle({
      name: skill + ' 评估项目\n[$review](/skills/review/SKILL.md)',
    }),
    '$side-hustle-test 评估项目 $review',
  )

  assert.equal(
    conversationTitle({ preview: '[$side-hustle-test](C:/Users/y254...' }),
    '$side-hustle-test',
  )

  assert.equal(
    conversationTitle({
      turns: [
        {
          id: 'turn',
          status: 'completed',
          items: [
            { id: 'user', type: 'userMessage', text: skill + ' 评估项目' },
          ],
        },
      ],
    }),
    '$side-hustle-test 评估项目',
  )

  assert.equal(
    conversationTitle({ name: '[$工具](app://connector)' }),
    '[$工具](app://connector)',
  )
})

test('标题清理完整和截断的附件元数据，并保留用户文字与正常名称', () => {
  for (const suffix of [
    '<coder_attachments>\n[{"id":"file","name":"image.png"}]\n</coder_attachments>',
    '<coder_attachments>\n[{"id":"file","na...',
  ]) {
    assert.equal(
      conversationTitle({ name: '调整模型面板\n' + suffix }),
      '调整模型面板',
    )
  }

  assert.equal(conversationTitle({ name: '  标题\n第二行  ' }), '标题 第二行')

  assert.equal(
    conversationTitle({ name: '修复 <select> 的样式' }),
    '修复 <select> 的样式',
  )
})

test('污染标题为空时按预览、首条用户正文、附件名称和默认名称回退，不修改会话', () => {
  const polluted = '<coder_attachments>\n[{"id":"file"}]\n</coder_attachments>'

  assert.equal(
    conversationTitle({ name: polluted, preview: '修复标题\n' + polluted }),
    '修复标题',
  )

  const conversation = {
    name: polluted,
    turns: [
      {
        id: 'turn',
        status: 'completed',
        items: [
          {
            id: 'user',
            type: 'userMessage',
            text: '这个 select 太高了\n' + polluted,
          },
        ],
      },
    ],
  }
  const original = JSON.stringify(conversation)

  assert.equal(conversationTitle(conversation), '这个 select 太高了')

  assert.equal(JSON.stringify(conversation), original)

  assert.equal(
    conversationTitle({
      name: polluted,
      turns: [
        {
          id: 'turn',
          status: 'completed',
          items: [
            {
              id: 'user',
              type: 'userMessage',
              text: '',
              attachments: [
                {
                  id: 'file',
                  name: '截图.png',
                  mime: 'image/png',
                  kind: 'image',
                  size: 1,
                },
              ],
            },
          ],
        },
      ],
    }),
    '截图.png',
  )

  assert.equal(conversationTitle({ name: polluted }), '新会话')

  assert.equal(conversationTitle(null, '新聊天'), '新聊天')
})
