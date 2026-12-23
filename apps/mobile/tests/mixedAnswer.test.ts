import assert from 'node:assert/strict'
import test from 'node:test'
import {
  mixedAnswerCitationNumbers,
  mixedAnswerImageIds,
  mixedAnswerVersion,
  validateMixedAnswer,
} from '@coder/protocol/mixedAnswer'
import {
  mixedAnswerMarkdown,
  mixedChartTable,
} from '@coder/protocol/mixedAnswerMarkdown'
import {
  invalidMixedAnswer,
  mixedDataExamples,
  recipeAnswer,
  shortMixedAnswer,
} from '@coder/protocol/mixedAnswerExamples'
import { flowPoints } from '../src/components/graphicLayout'

test('validates pie, scatter and mixed bar/line data and keeps readable tables', () => {
  const pie = {
    type: 'chart',
    kind: 'pie',
    labels: ['甲', '乙'],
    unit: '件',
    series: [{ name: '分布', values: [2, null] }],
    citations: [],
  }
  const scatter = {
    type: 'chart',
    kind: 'scatter',
    xLabel: '时长',
    yLabel: '成本',
    series: [
      {
        name: '样本',
        points: [
          [0, -1],
          [3, 8],
        ],
      },
    ],
    citations: [],
  }
  const combo = {
    type: 'chart',
    kind: 'combo',
    labels: ['周一', '周二'],
    unit: '件',
    series: [
      { name: '实际', kind: 'bar', values: [7, 8] },
      { name: '计划', kind: 'line', values: [8, null] },
    ],
    citations: [],
  }
  const rejected = [
    { ...pie, series: [{ name: '负数', values: [2, -1] }] },
    { ...pie, series: [{ name: '零', values: [0, 0] }] },
    { ...scatter, series: [{ name: '错误点', points: [[1, 2, 3]] }] },
    { ...combo, series: combo.series.slice(0, 1) },
  ]
  const source = [...rejected, pie, scatter, combo]
    .map((chart) => '```coder-mixed-v1\n' + JSON.stringify(chart) + '\n```')
    .join('\n\n')
  const result = conversationAnswer(source)
  const charts =
    result.presentation?.sections[0].blocks.filter(
      (block) => block.type === 'chart',
    ) ?? []

  assert.deepEqual(
    charts.map(({ kind }) => kind),
    ['pie', 'scatter', 'combo'],
  )

  assert.deepEqual(
    charts.map((chart) => mixedChartTable(chart).rows),
    [
      [
        ['甲', '2'],
        ['乙', '—'],
      ],
      [
        ['样本', '0', '-1'],
        ['样本', '3', '8'],
      ],
      [
        ['周一', '7', '8'],
        ['周二', '8', '—'],
      ],
    ],
  )

  assert.match(result.text, new RegExp('\\| 系列 \\| 时长 \\| 成本 \\|'))
})

test('recovers local mixed blocks in unlabeled or JSON fences without consuming other code', () => {
  const summary =
    '```\n{"type":"summary","items":[{"label":"城市","value":"沈阳"}]}\n```'
  const status =
    '```json\n{"type":"status","label":"已完成","tone":"success"}\n```'
  const ordinary = '```json\n{"type":"connection","port":8080}\n```'
  const invalid = '```json\n{"type":"summary","items":[]}\n```'
  const example = '````markdown\n' + summary + '\n````'
  const source = ['天气概览', summary, status, ordinary, invalid, example].join(
    '\n\n',
  )

  assert.deepEqual(conversationAnswer(source), { text: source })

  const answer = conversationAnswer(source, [], true)

  assert.deepEqual(
    answer.presentation?.sections[0].blocks.map(({ type }) => type),
    ['markdown', 'summary', 'status', 'markdown'],
  )

  assert.match(answer.text, new RegExp('沈阳'))

  assert.ok(answer.text.includes(ordinary))

  assert.ok(answer.text.includes(invalid))

  assert.ok(answer.text.includes(example))

  for (const text of [
    ordinary,
    invalid,
    example,
    status.slice(0, -3),
    '普通 Markdown',
  ]) {
    assert.deepEqual(conversationAnswer(text, [], true), { text })
  }
})
import {
  conversationAnswer,
  conversationStreamingMarkdown,
} from '@coder/protocol/conversationMixedAnswer'

test('renders registered gallery, notice, progress and accordion blocks with readable fallbacks', () => {
  const slides = [
    { assetId: 'upload', alt: '部署前', caption: '第一张' },
    { assetId: 'other-turn', alt: '其他会话图片', caption: '不可访问' },
    { url: 'https://example.com/after.png', alt: '部署后', caption: '第二张' },
  ]
  const blocks = [
    { type: 'carousel', slides },
    {
      type: 'carousel',
      slides: [{ ...slides[2], url: 'http://example.com/after.png' }],
    },
    {
      type: 'carousel',
      slides: [{ ...slides[2], url: 'https://a@b.test/image.png' }],
    },
    { type: 'notice', title: '变更提醒', text: '先暂停调度', tone: 'warning' },
    { type: 'progress', label: '任务进度', value: 2, total: 4, unit: '项' },
    { type: 'progress', label: '越界', value: 5, total: 4, unit: null },
    { type: 'accordion', items: [{ title: '排查步骤', text: '查看日志' }] },
  ]
  const reply = blocks
    .map((block) => '```coder-mixed-v1\n' + JSON.stringify(block) + '\n```')
    .join('\n\n')
  const result = conversationAnswer(reply, [
    {
      id: 'stored',
      sourceId: 'upload',
      name: 'before.png',
      mime: 'image/png',
      kind: 'image',
      size: 24,
    },
  ])

  assert.ok(result.presentation)

  assert.deepEqual(
    result.presentation.sections[0].blocks.map(({ type }) => type),
    ['carousel', 'notice', 'progress', 'accordion'],
  )

  assert.deepEqual([...mixedAnswerImageIds(result.presentation)], ['stored'])

  assert.match(
    result.text,
    new RegExp(
      '部署前 · 第一张[\\s\\S]*部署后[\\s\\S]*变更提醒[\\s\\S]*2 \\/ 4 项（50%）[\\s\\S]*查看日志',
    ),
  )

  assert.doesNotMatch(result.text, new RegExp('其他会话图片|越界'))
})

test('validates tabs, metric, detail and status blocks and preserves their text in fallback', () => {
  const blocks = [
    {
      type: 'tabs',
      tabs: [
        { label: '概况', text: '已经登记' },
        { label: '处理', text: '尚未开始' },
      ],
      citations: [3, 9],
    },
    { type: 'metric', label: '待办件数', value: 0, unit: '件', citations: [] },
    {
      type: 'detail',
      items: [{ label: '登记人', value: '值班员[3]' }],
      citations: [],
    },
    { type: 'status', label: '已受理', tone: 'success', citations: [] },
  ]
  const answer = validateMixedAnswer(
    {
      version: mixedAnswerVersion,
      lead: null,
      sections: [
        {
          heading: null,
          blocks: [
            ...blocks,
            {
              ...blocks[0],
              tabs: [
                { label: '重复', text: '甲' },
                { label: ' 重复 ', text: '乙' },
              ],
            },
            { ...blocks[1], value: Number.POSITIVE_INFINITY },
            { ...blocks[2], items: [{ label: '缺失', value: '' }] },
            { ...blocks[3], tone: 'unknown' },
          ],
        },
      ],
    },
    new Set([3]),
  )

  assert.ok(answer)

  assert.deepEqual(
    answer.sections[0].blocks.map(({ type }) => type),
    ['tabs', 'metric', 'detail', 'status'],
  )

  assert.deepEqual(mixedAnswerCitationNumbers(answer), [3])

  assert.match(
    mixedAnswerMarkdown(answer),
    new RegExp(
      '### 概况[\\s\\S]+### 处理[\\s\\S]+\\*\\*待办件数\\*\\* · 0 件[\\s\\S]+登记人[\\s\\S]+已受理',
    ),
  )

  const reply = blocks
    .map((block) => '```coder-mixed-v1\n' + JSON.stringify(block) + '\n```')
    .join('\n\n')
  const conversation = conversationAnswer(reply)

  assert.equal(conversation.presentation?.sections[0].blocks.length, 4)

  assert.match(conversation.text, new RegExp('尚未开始'))
})

test('renders summary blocks and rejects oversized summaries', () => {
  const block = {
    type: 'summary',
    items: [
      { label: '任务计划 ID', value: '92000199' },
      { label: '传感器类型', value: 'SAR' },
    ],
    citations: [],
  }
  const answer = conversationAnswer(
    '```coder-mixed-v1\n' + JSON.stringify(block) + '\n```',
  )

  assert.deepEqual(
    answer.presentation?.sections[0].blocks.map(({ type }) => type),
    ['summary'],
  )

  assert.match(
    answer.text,
    new RegExp('任务计划 ID.*92000199[\\s\\S]*传感器类型.*SAR'),
  )

  const oversized = {
    ...block,
    items: Array.from({ length: 13 }, (_, index) => ({
      label: '字段 ' + index,
      value: '值',
    })),
  }

  assert.equal(
    conversationAnswer(
      '```coder-mixed-v1\n' + JSON.stringify(oversized) + '\n```',
    ).presentation,
    undefined,
  )
})

test('renders checklist and comparison blocks and rejects mismatched values', () => {
  const blocks = [
    {
      type: 'checklist',
      items: [
        { text: '完成参数校验', checked: true },
        { text: '补充错误处理', checked: false },
      ],
      citations: [],
    },
    {
      type: 'comparison',
      headings: ['方案 A', '方案 B'],
      rows: [{ label: '耗时', values: ['2 天', '4 天'] }],
      citations: [],
    },
    {
      type: 'comparison',
      headings: ['方案 A', '方案 B'],
      rows: [{ label: '耗时', values: ['2 天'] }],
      citations: [],
    },
  ]
  const answer = conversationAnswer(
    blocks
      .map((block) => '```coder-mixed-v1\n' + JSON.stringify(block) + '\n```')
      .join('\n'),
  )

  assert.deepEqual(
    answer.presentation?.sections[0].blocks.map(({ type }) => type),
    ['checklist', 'comparison'],
  )

  assert.match(
    answer.text,
    new RegExp(
      '\\[x\\] 完成参数校验[\\s\\S]*\\[ \\] 补充错误处理[\\s\\S]*\\| 方案 A \\| 方案 B \\|',
    ),
  )
})

test('validates reference ownership, seven block shapes and readable fallbacks', () => {
  const recipe = recipeAnswer(true)
  const mixed = validateMixedAnswer(
    {
      ...recipe,
      version: mixedAnswerVersion,
      lead: recipe.lead + '[999]',
      sections: [
        ...recipe.sections,
        { heading: '补充', blocks: mixedDataExamples },
      ],
    },
    new Set([1, 2]),
    new Set(['photo-tomato-base']),
  )

  assert.ok(mixed)

  assert.deepEqual(mixedAnswerCitationNumbers(mixed), [1, 2])
  const markdown = mixedAnswerMarkdown(mixed)

  assert.match(markdown, new RegExp('3\\. 加入约 150 毫升'))

  assert.match(markdown, new RegExp('审批 → 提交（退回）'))

  assert.match(markdown, new RegExp('\\| 2 月 \\| — \\|'))

  assert.doesNotMatch(markdown, new RegExp('999'))

  assert.match(markdown, new RegExp('图片：番茄块变软'))

  assert.equal(validateMixedAnswer(invalidMixedAnswer, new Set([1])), undefined)

  assert.equal(
    validateMixedAnswer({ ...shortMixedAnswer, version: 99 }, new Set([1])),
    undefined,
  )

  assert.equal(
    validateMixedAnswer({ ...shortMixedAnswer, version: 1 }, new Set([1]))
      ?.sections[0].heading,
    null,
  )

  const missing = validateMixedAnswer(
    { ...recipe, version: 1 },
    new Set([1, 2]),
  )

  assert.equal(missing?.sections[1].blocks.length, 2)
})

test('drops misaligned charts and dangling flow edges without losing valid text', () => {
  const valid = validateMixedAnswer(
    {
      version: 1,
      lead: null,
      sections: [
        {
          heading: null,
          blocks: [
            { type: 'markdown', text: '可读正文。[5]', citations: [] },
            {
              type: 'chart',
              kind: 'bar',
              labels: ['甲', '乙'],
              unit: '元',
              series: [{ name: '收入', values: [2] }],
              citations: [],
            },
            {
              type: 'flowchart',
              nodes: [
                { id: 'a', label: '甲' },
                { id: 'b', label: '乙' },
              ],
              edges: [{ from: 'a', to: 'c', label: null }],
              citations: [],
            },
          ],
        },
      ],
    },
    new Set(),
  )

  assert.deepEqual(valid?.sections[0].blocks, [
    { type: 'markdown', text: '可读正文。', citations: [] },
  ])

  assert.deepEqual(
    flowPoints({
      type: 'flowchart',
      citations: [],
      nodes: [
        { id: 'a', label: '提交' },
        { id: 'b', label: '审批' },
      ],
      edges: [
        { from: 'a', to: 'b', label: null },
        { from: 'b', to: 'a', label: '退回' },
      ],
    }).map(({ y }) => y),
    [0, 84],
  )
})

test('keeps grouped commands, directory depth, and rich tabs in copied answers', () => {
  const blocks = [
    {
      type: 'workflow',
      language: 'bash',
      groups: [{ title: '检查', text: 'npm test # [1]' }],
    },
    {
      type: 'tree',
      items: [
        { name: 'apps/', depth: 0 },
        { name: 'mobile/', depth: 1, description: '前端' },
      ],
    },
    {
      type: 'process',
      variant: 'list',
      items: [{ title: '验收', description: '独立验证' }],
    },
    {
      type: 'resources',
      items: [
        {
          title: '说明',
          url: './README.md',
          status: { label: '已更新', tone: 'success' },
        },
      ],
    },
    {
      type: 'allocation',
      unit: '小时',
      items: [
        { label: '甲', value: 0.1 },
        { label: '乙', value: 0.2 },
      ],
    },
    {
      type: 'tabs',
      title: '任务详情',
      tabs: [
        {
          label: '概览',
          blocks: [{ type: 'metric', label: '任务数', value: 3, unit: null }],
        },
        { label: '说明', text: '兼容旧格式' },
      ],
    },
  ]
  const reply = blocks
    .map(
      (block) =>
        '\x60\x60\x60coder-mixed-v1\n' +
        JSON.stringify(block) +
        '\n\x60\x60\x60',
    )
    .join('\n\n')
  const answer = conversationAnswer(reply)

  assert.deepEqual(
    answer.presentation?.sections[0].blocks.map(({ type }) => type),
    blocks.map(({ type }) => type),
  )

  assert.match(answer.text, new RegExp('npm test # \\[1\\]'))

  assert.match(answer.text, new RegExp('- apps\\/\\n {2}- mobile\\/ · 前端'))

  assert.match(answer.text, new RegExp('1\\. \\*\\*验收\\*\\* · 独立验证'))

  assert.match(
    answer.text,
    new RegExp('\\[说明\\]\\(<\\.\\/README\\.md>\\)（已更新）'),
  )

  assert.match(answer.text, new RegExp('\\| 合计 \\| 0\\.3 小时 \\|'))

  assert.match(answer.text, new RegExp('\\*\\*任务数\\*\\* · 3'))

  assert.match(answer.text, new RegExp('兼容旧格式'))
})

test('rejects duplicate structure, unsafe resource URLs and invalid allocations without hiding the rest of the answer', () => {
  const blocks = [
    { type: 'markdown', text: '有效正文' },
    {
      type: 'tree',
      items: [
        { name: 'apps/', depth: 0 },
        { name: 'mobile/', depth: 3 },
      ],
    },
    {
      type: 'resources',
      items: [{ title: '坏链接', url: 'javascript:alert(1)' }],
    },
    { type: 'allocation', unit: '小时', items: [{ label: '负值', value: -1 }] },
    {
      type: 'allocation',
      unit: null,
      items: [
        { label: '甲', value: 1e308 },
        { label: '乙', value: 1e308 },
      ],
    },
    {
      type: 'tabs',
      tabs: [
        { label: '嵌套', blocks: [{ type: 'tabs', tabs: [] }] },
        { label: '说明', text: '兼容旧格式' },
      ],
    },
    { type: 'resources', items: [{ title: '未确认路径', url: './README.md' }] },
  ].map((block) => ({ ...block, citations: [] }))
  const answer = validateMixedAnswer(
    {
      version: 1,
      lead: null,
      sections: [{ heading: null, blocks }],
    },
    new Set(),
    new Set(),
    new Set(),
  )

  assert.deepEqual(
    answer?.sections[0].blocks.map(({ type }) => type),
    ['markdown', 'resources'],
  )

  assert.equal(
    answer?.sections[0].blocks[1].type === 'resources' &&
      answer.sections[0].blocks[1].items[0].url,
    undefined,
  )
})

test('a feedback edge preserves branch heights even when nodes arrive out of order', () => {
  const points = flowPoints({
    type: 'flowchart',
    citations: [],
    nodes: [
      { id: 'test', label: '联调' },
      { id: 'front', label: '前端' },
      { id: 'end', label: '验收' },
      { id: 'back', label: '后端' },
      { id: 'start', label: '需求', description: '定义目标' },
    ],
    edges: [
      { from: 'start', to: 'front', label: null },
      { from: 'start', to: 'back', label: null },
      { from: 'front', to: 'test', label: null },
      { from: 'back', to: 'test', label: null },
      { from: 'test', to: 'end', label: null },
      { from: 'test', to: 'start', label: '返工', feedback: true },
    ],
  })

  assert.deepEqual(
    points.map(({ y }) => y),
    [168, 84, 252, 84, 0],
  )

  assert.equal(points.at(-1)?.name, '需求\n定义目标')
})

test('混排提示省略颜色时保留正文，显式颜色继续校验', () => {
  const notice = {
    type: 'notice',
    title: '查询失败',
    text: '当前暂无实时数据。',
  }
  const fence = '```coder-mixed-v1\n'
  const decoded = conversationAnswer(fence + JSON.stringify(notice) + '\n```')

  assert.deepEqual(decoded.presentation?.sections[0].blocks, [
    { ...notice, citations: [], tone: 'info' },
  ])

  assert.match(decoded.text, new RegExp('当前暂无实时数据'))

  for (const tone of ['warning', 'unknown']) {
    const reply = conversationAnswer(
      fence + JSON.stringify({ ...notice, tone }) + '\n```',
    )

    assert.equal(
      reply.presentation?.sections[0].blocks[0].type,
      tone === 'warning' ? 'notice' : undefined,
    )
  }
})

test('混排围栏分片到达时只预览已收到的正文', () => {
  const fence = '```coder-mixed-v1'
  const prose = '已检查页面。'

  for (let length = 3; length <= fence.length; length++) {
    const partial = fence.slice(0, length)

    assert.equal(conversationStreamingMarkdown(partial), '')

    assert.equal(
      conversationStreamingMarkdown(prose + '\r\n\r\n' + partial).trim(),
      prose,
    )
  }

  assert.equal(conversationStreamingMarkdown('```\n\n'), '')

  assert.equal(conversationStreamingMarkdown(fence + '\n{"type":"summary"'), '')

  for (const code of [
    '```js\nconst example = 1',
    '```\ncode\n```',
    '````markdown\n' + fence + '\n````',
  ]) {
    assert.equal(conversationStreamingMarkdown(code), code)
  }

  assert.equal(
    conversationStreamingMarkdown('```coder-mixed', false),
    '```coder-mixed',
  )
})

test('streams Markdown, validates inline layout blocks once and resolves only images from the same turn', () => {
  const image =
    '```coder-mixed-v1\n{"type":"image","assetId":"upload","alt":"番茄出汁","caption":"加水前"}\n```'
  const source = '先看用料。\n\n' + image + '\n\n然后加水。'

  assert.equal(
    conversationStreamingMarkdown(source.slice(0, -15)).trim(),
    '先看用料。',
  )
  const state = conversationAnswer(source, [
    {
      id: 'stored',
      sourceId: 'upload',
      name: '番茄.png',
      mime: 'image/png',
      size: 42,
      kind: 'image',
    },
  ])

  assert.deepEqual(
    state.presentation?.sections[0].blocks.map(({ type }) => type),
    ['markdown', 'image', 'markdown'],
  )

  assert.match(state.text, new RegExp('图片：番茄出汁'))

  assert.match(conversationAnswer(source).text, new RegExp('番茄出汁 · 加水前'))

  assert.equal(
    conversationAnswer('````markdown\n' + image + '\n````').presentation,
    undefined,
  )

  assert.equal(
    conversationAnswer('说明。\n```coder-mixed-v1\n{"type":').text,
    '说明。',
  )

  assert.equal(
    conversationAnswer('说明。\n```coder-mixed-v1\nnot JSON\n```').text,
    '说明。',
  )
})

test('restores a notice whose marked fence starts on the same line as the prose', () => {
  const notice = {
    type: 'notice',
    title: '未查到天气数据',
    text: '当前天气无法确认。',
    tone: 'warning',
  }
  const prefix = '本地搜索结果只有旅游页面。'
  const fence = '```coder-mixed-v1\n' + JSON.stringify(notice) + '\n```'
  const answer = conversationAnswer(prefix + ' ' + fence + '\n\n其他说明。')

  assert.deepEqual(answer.presentation?.sections[0].blocks, [
    { type: 'markdown', text: prefix, citations: [] },
    { ...notice, citations: [] },
    { type: 'markdown', text: '其他说明。', citations: [] },
  ])

  assert.doesNotMatch(answer.text, new RegExp('coder-mixed-v1'))

  const next = conversationAnswer(prefix + ' ```coder-mixed-v1\n\n' + fence)

  assert.equal(next.presentation?.sections[0].blocks.at(-1)?.type, 'notice')

  for (const example of [
    '````markdown\n' + prefix + fence + '\n````',
    prefix + ' ```coder-mixed-v1\ninvalid JSON\n```',
    prefix + ' ' + fence.slice(0, -4),
  ]) {
    assert.deepEqual(conversationAnswer(example), { text: example })
  }
})
