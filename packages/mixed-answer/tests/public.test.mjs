import assert from 'node:assert/strict'
import test from 'node:test'
import {
  conversationAnswer,
  conversationMixedFence,
  conversationMixedInstruction,
  conversationTaskReceipt,
  mixedAnswerExamples,
  mixedAnswerImageIds,
  mixedAnswerMarkdown,
  progressStepLimit,
  validateMixedAnswer,
} from '@coder/mixed-answer'

test('项目回执恢复独立的组件 JSON，并保留代码示例和未知对象', () => {
  const summary = JSON.stringify({
    type: 'summary',
    items: [
      {
        label: '交付文件',
        value: 'D:\\计算器\\calculator.html',
        tone: 'success',
      },
    ],
  })
  const steps = JSON.stringify({ type: 'steps', items: ['打开页面'] })
  const example = ['```javascript', steps, '```'].join('\n')
  const unknown = JSON.stringify({ type: 'unknown', action: 'run' })
  const source = ['验证完毕。', summary, example, unknown, steps].join('\n\n')
  const { text, presentation } = conversationTaskReceipt(source)

  assert.equal(conversationAnswer(source).text, source)

  assert.deepEqual(
    presentation.sections.flatMap(({ blocks }) =>
      blocks.map(({ type }) => type),
    ),
    ['markdown', 'summary', 'markdown', 'steps'],
  )

  assert.equal(
    presentation.sections[0].blocks[1].items[0].value,
    'D:\\计算器\\calculator.html',
  )

  assert.ok(text.includes(example))

  assert.ok(text.includes(unknown))

  assert.ok(!text.includes(summary))

  const marked = ['```coder-mixed-v1', steps, '```', '', summary].join('\n')
  const original = conversationAnswer(marked)
  const recovered = conversationTaskReceipt(
    original.text,
    original.presentation,
  )

  assert.deepEqual(
    recovered.presentation.sections.flatMap(({ blocks }) =>
      blocks.map(({ type }) => type),
    ),
    ['steps', 'summary'],
  )

  assert.ok(!recovered.text.includes(summary))
})

test('公开入口可以独立生成提示、解析示例、还原正文', () => {
  const source = Object.entries(mixedAnswerExamples)
    .map(([type, [, fields]]) => {
      const json = JSON.stringify({ type, ...fields })

      assert.ok(conversationMixedInstruction().includes(json))

      return ['```' + conversationMixedFence, json, '```'].join('\n')
    })
    .join('\n\n')
  const { presentation, text } = conversationAnswer('核对结果 [1]\n' + source, [
    { kind: 'image', id: '本轮ID' },
  ])

  assert.deepEqual(
    presentation.sections.flatMap((s) => s.blocks.map((b) => b.type)),
    ['markdown', ...Object.keys(mixedAnswerExamples)],
  )

  assert.equal(text, mixedAnswerMarkdown(presentation))

  assert.match(text, new RegExp('等待中'))

  assert.match(text, new RegExp('提交周报'))

  assert.doesNotMatch(text, new RegExp('coder-mixed-v1'))
})

test('图片组解析本轮别名，过滤其他附件并保留图片顺序和 Markdown', () => {
  const attached = { assetId: 'upload', alt: '首页', caption: '移动端' }
  const remote = {
    url: 'https://example.org/details.png',
    alt: '详情页',
    caption: '桌面端\n详情',
  }
  const unrelated = {
    assetId: 'another-turn',
    alt: '其他图片',
    caption: '隐藏',
  }
  const block = { type: 'imageGrid', images: [attached, unrelated, remote] }
  const source = ['```coder-mixed-v1', JSON.stringify(block), '```'].join('\n')
  const { presentation, text } = conversationAnswer(source, [
    { kind: 'image', id: 'stored', sourceId: 'upload' },
  ])

  assert.deepEqual(presentation.sections[0].blocks, [
    {
      ...block,
      images: [{ ...attached, assetId: 'stored' }, remote],
      citations: [],
    },
  ])

  assert.deepEqual([...mixedAnswerImageIds(presentation)], ['stored'])

  assert.equal(
    text,
    '- 首页 · 移动端\n- [详情页](<https://example.org/details.png>) · 桌面端 详情',
  )
})

test('图片组拒绝空数组、超过八张和无效的图片来源', () => {
  const image = {
    url: 'https://example.org/photo.png',
    alt: '图',
    caption: '图注',
  }
  const invalid = [
    [],
    Array(9).fill(image),
    [{ ...image, url: 'http://example.org/photo.png' }],
    [{ ...image, url: 'https://example.org@other.example/photo.png' }],
    [{ ...image, assetId: 'owned' }],
    [{ alt: '图', caption: '图注', assetId: 'another-turn' }],
  ]

  for (const images of invalid) {
    const blocks = [{ type: 'imageGrid', images, citations: [] }]

    assert.equal(
      validateMixedAnswer(
        { version: 1, lead: null, sections: [{ heading: null, blocks }] },
        new Set(),
        new Set(['owned']),
      ),
      undefined,
    )
  }

  const images = Array(8).fill(image)
  const blocks = [{ type: 'imageGrid', images, citations: [] }]

  assert.deepEqual(
    validateMixedAnswer(
      { version: 1, lead: null, sections: [{ heading: null, blocks }] },
      new Set(),
    ).sections[0].blocks,
    blocks,
  )
})

test('排除伪造状态、越界数据和执行指令，保留可展示的合法步骤', () => {
  const step = { label: '检查文件', state: 'verified', detail: '核对完成' }
  const steps = { type: 'toolSteps', items: [step], citations: [] }
  const node = { text: '开始检查', time: '10:00', state: 'running' }
  const progress = { type: 'progressSteps', items: [node], citations: [] }
  const blocks = [
    { ...steps, items: [{ ...step, state: 'constructor' }] },
    { ...steps, items: Array(21).fill(step) },
    { type: 'reminder', time: '', text: '不完整', citations: [] },
    { ...steps, items: [{ ...step, exec: 'run' }], action: 'send' },
    { ...progress, items: [{ ...node, state: 'constructor' }] },
    { ...progress, items: Array(progressStepLimit + 1).fill(node) },
    { ...progress, items: [{ ...node, time: '1'.repeat(81) }] },
    { ...progress, items: [{ ...node, text: ' ' }] },
    { ...progress, items: [{ ...node, action: 'send' }] },
  ]
  const answer = validateMixedAnswer(
    { version: 1, lead: null, sections: [{ heading: null, blocks }] },
    new Set(),
  )

  assert.deepEqual(answer.sections[0].blocks, [steps, progress])
})

test('多项读数可混排展示并保留通用单位', () => {
  const source = [
    '```coder-mixed-v1',
    JSON.stringify({
      type: 'metrics',
      items: [
        { label: '已用内存', value: 12.15, unit: 'GB' },
        { label: 'CPU 使用率', value: '25%', unit: null },
        { label: '网络延迟', value: 18, unit: 'ms' },
      ],
    }),
    '```',
  ].join('\n')
  const { presentation, text } = conversationAnswer(source)

  assert.equal(presentation?.sections[0].blocks[0].type, 'metrics')

  assert.match(text, new RegExp('CPU 使用率'))

  assert.match(text, new RegExp('18 ms'))

  const invalid = validateMixedAnswer(
    {
      version: 1,
      lead: null,
      sections: [
        {
          heading: null,
          blocks: [
            {
              type: 'metrics',
              citations: [],
              items: Array(9).fill({ label: '读数', value: 1 }),
            },
          ],
        },
      ],
    },
    new Set(),
  )

  assert.equal(invalid, undefined)
})

test('摘要状态颜色经过校验后保留，非法颜色不会展示', () => {
  const summary = {
    type: 'summary',
    citations: [],
    items: [
      { label: '已完成', value: '安装成功', tone: 'success' },
      {
        label: '尚未验证',
        value: '[运行测试](https://example.org/test)',
        tone: 'warning',
      },
    ],
  }
  const answer = validateMixedAnswer(
    {
      version: 1,
      lead: null,
      sections: [{ heading: null, blocks: [summary] }],
    },
    new Set(),
  )

  assert.deepEqual(answer.sections[0].blocks[0], summary)

  assert.deepEqual(
    validateMixedAnswer(
      {
        version: 1,
        lead: null,
        sections: [
          {
            heading: null,
            blocks: [
              {
                ...summary,
                items: [{ label: '结果', value: '已完成', tone: 'rainbow' }],
              },
            ],
          },
        ],
      },
      new Set(),
    ),
    undefined,
  )
})
