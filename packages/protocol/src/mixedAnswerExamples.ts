import { mixedAnswerVersion } from './mixedAnswer'

/** Provide a complete recipe with the same component capabilities as the real request.
 * @param images Whether to include the illustrative image block.
 */
export function recipeAnswer(images: boolean) {
  return {
    lead: '两人份，约 20 分钟。先把番茄炒出汁，再煮豆腐，最后下虾仁。[1]',
    sections: [
      {
        heading: '食材准备',
        blocks: [
          {
            type: 'table',
            headers: ['食材', '两人份用量', '处理方式'],
            rows: [
              ['番茄', '中等大小 2 个', '切块'],
              ['嫩豆腐', '300 克', '切块'],
              ['去壳虾仁', '180 克', '去虾线并沥干'],
              ['蒜', '2 瓣', '切末'],
              ['清水', '约 150 毫升', '炒出番茄汁后加入'],
              ['油、盐', '少量', '油用来炒蒜，盐最后调味'],
            ],
            citations: [1],
          },
        ],
      },
      {
        heading: '烹饪步骤',
        blocks: [
          {
            type: 'steps',
            items: [
              '锅里放少量油，炒香蒜末。',
              '放入番茄块，炒到番茄变软、锅底明显有汁。',
            ],
            citations: [1],
          },
          ...(images
            ? [
                {
                  type: 'image',
                  assetId: 'photo-tomato-base',
                  alt: '番茄块变软，锅底有明显番茄汁',
                  caption: '番茄炒到这个状态，再加清水。',
                  citations: [2],
                },
              ]
            : []),
          {
            type: 'steps',
            items: [
              '加入约 150 毫升清水，煮开后放入豆腐，小火煮 3 分钟。',
              '放入虾仁，煮到虾肉不透明，再加盐调味。',
            ],
            citations: [1],
          },
        ],
      },
    ],
  }
}

export const shortMixedAnswer = {
  lead: null,
  sections: [
    {
      heading: null,
      blocks: [
        { type: 'markdown', text: '去壳虾仁约 180 克。[1]', citations: [1] },
      ],
    },
  ],
}

export const mixedDataExamples = [
  { type: 'list', items: ['身份证明', '收款凭证'], citations: [1] },
  {
    type: 'link',
    label: '办理说明',
    url: 'https://example.org/guide',
    citations: [1],
  },
  {
    type: 'quote',
    text: '试运行期间保留原有审批流程。',
    attribution: '试运行通知',
    citations: [1],
  },
  {
    type: 'code',
    language: 'ts',
    text: 'const ready = items[1].ready',
    citations: [],
  },
  { type: 'citation', citations: [1, 2] },
  {
    type: 'timeline',
    events: [{ date: '6 月 3 日', text: '启动试运行' }],
    citations: [1],
  },
  {
    type: 'flowchart',
    nodes: [
      { id: 'submit', label: '提交' },
      { id: 'review', label: '审批' },
    ],
    edges: [
      { from: 'submit', to: 'review', label: null },
      { from: 'review', to: 'submit', label: '退回' },
    ],
    citations: [1],
  },
  {
    type: 'chart',
    kind: 'line',
    labels: ['1 月', '2 月', '3 月'],
    series: [{ name: '费用', values: [12, null, 15] }],
    unit: '万元',
    citations: [1],
  },
]

export const invalidMixedAnswer = {
  version: mixedAnswerVersion,
  lead: null,
  sections: [
    { heading: null, blocks: [] },
    {
      heading: '坏数据',
      blocks: [
        { type: 'html', citations: [] },
        {
          type: 'table',
          headers: ['一', '二'],
          rows: [['一']],
          citations: [9],
        },
      ],
    },
  ],
}
