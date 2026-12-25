import { conversationMixedFence } from './conversationMixedAnswer.js'
import type { MixedAnswerBlock } from './mixedAnswer.js'

type Component = Exclude<MixedAnswerBlock['type'], 'markdown'>
type Fields<T> = T extends MixedAnswerBlock
  ? Omit<T, 'type' | 'citations'> & { citations?: number[] }
  : never
type Examples = {
  [K in Component]: [string, Fields<Extract<MixedAnswerBlock, { type: K }>>]
}

export const mixedAnswerExamples: Examples = {
  toolSteps: [
    '展示已知的工具步骤，state 可用 waiting、running、verified、failed、paused，不能虚构执行结果',
    { items: [{ label: '整理数据', state: 'waiting', detail: '等待输入' }] },
  ],
  reminder: [
    '展示提醒草稿，只作说明，不会自动创建提醒',
    { time: '明天 09:00', text: '提交周报' },
  ],
  summary: [
    '概括结论；结果可用 info、success、warning 或 danger 标注颜色，值中的 Markdown 链接应使用简短链接文字',
    {
      items: [
        { label: '已完成', value: '工具已安装', tone: 'success' },
        { label: '尚未验证', value: '组件测试待运行', tone: 'warning' },
      ],
    },
  ],
  detail: ['查看对象字段', { items: [{ label: '版本', value: '1.0' }] }],
  metric: ['突出读数', { label: '耗时', value: 3, unit: '秒' }],
  metrics: [
    '同时突出多个相关读数，例如内存、CPU、网络或价格；每项填写 label、value 和可选的 unit',
    {
      items: [
        { label: '已用内存', value: 12.15, unit: 'GB' },
        { label: '总内存', value: 31.27, unit: 'GB' },
        { label: '占用', value: 38.8, unit: '%' },
      ],
    },
  ],
  status: ['标记状态', { label: '通过', tone: 'success' }],
  progress: ['展示进度', { label: '已处理', value: 2, total: 5, unit: '份' }],
  progressSteps: [
    '按顺序展示有进展记录的流程节点，可加上 time 和已知的状态，state 可用 pending、running、completed、failed、cancelled',
    {
      items: [
        { text: '已收到申请', state: 'completed' },
        { text: '正在审核材料', state: 'running' },
      ],
    },
  ],
  checklist: [
    '待办按实际完成状态勾选',
    {
      items: [
        { text: '起草', checked: true },
        { text: '复核', checked: false },
      ],
    },
  ],
  timeline: ['按时间回顾', { events: [{ date: '5月1日', text: '上线' }] }],
  comparison: [
    '横向对比保留 type="comparison"，headings 填比较对象，每行的 values 与对象一一对应',
    {
      headings: ['火车', '飞机'],
      rows: [{ label: '耗时', values: ['5小时', '2小时'] }],
    },
  ],
  chart: [
    '看趋势用 line，分类用 bar，占比用 pie',
    {
      kind: 'line',
      labels: ['周一', '周二'],
      unit: '件',
      series: [{ name: '销量', values: [2, 3] }],
    },
  ],
  allocation: [
    '分配用量并汇总',
    { unit: '小时', items: [{ label: '测试', value: 2 }] },
  ],
  tabs: [
    '切换视图',
    {
      tabs: [
        { label: '概览', text: '已发布' },
        { label: '记录', text: '首次发布' },
      ],
    },
  ],
  accordion: [
    '折叠问答',
    { items: [{ title: '如何保存？', text: '按 Ctrl+S' }] },
  ],
  code: ['复制代码', { language: 'js', text: 'run()' }],
  workflow: [
    '分组复制命令',
    { language: 'sh', groups: [{ title: '测试', text: 'npm test' }] },
  ],
  tree: [
    '展示目录层级',
    {
      items: [
        { name: 'src', depth: 0 },
        { name: 'a.ts', depth: 1 },
      ],
    },
  ],
  flowchart: [
    '画分支流程',
    {
      nodes: [
        { id: 'a', label: '检查' },
        { id: 'b', label: '发布' },
      ],
      edges: [{ from: 'a', to: 'b', label: '通过' }],
    },
  ],
  link: ['突出入口', { label: '文档', url: 'https://example.org' }],
  resources: [
    '汇集资料或交付物',
    { items: [{ title: '报告', url: 'https://example.org' }] },
  ],
  quote: ['引用原文', { text: '原文', attribution: '出处' }],
  citation: ['引用正文已标注的来源 [1]', { citations: [1] }],
  image: [
    '展示本轮附件图片，assetId 填实际附件 ID',
    { assetId: '本轮ID', alt: '截图', caption: '首页' },
  ],
  carousel: [
    '浏览多张图片，附件用真实 assetId，网络图片用有效的 HTTPS 直链 url',
    { slides: [{ assetId: '本轮ID', alt: '截图', caption: '首页' }] },
  ],
  imageGrid: [
    '直接展开一组图片，按回复宽度自动换行。每张图填写本轮附件的真实 assetId 或有效的 HTTPS 图片直链 url，并提供 alt 和 caption，每组最多 8 张',
    {
      images: [
        { assetId: '本轮ID', alt: '首页截图', caption: '首页' },
        { assetId: '第二张图ID', alt: '详情页截图', caption: '详情页' },
      ],
    },
  ],
  notice: [
    '提醒风险或查询失败',
    { title: '查询失败', text: '暂时无法确认最新数据。', tone: 'warning' },
  ],
  process: [
    '分步方案有标题和说明时用 list 或 cards',
    {
      variant: 'list',
      items: [{ title: '备份', description: '复制原文件。' }],
    },
  ],
  table: [
    '表格用 table 组件，表头和每行列数相同，单元格填字符串',
    {
      headers: ['文件', '大小'],
      rows: [
        ['a.txt', '2 KB'],
        ['b.txt', '3 KB'],
      ],
    },
  ],
  steps: ['按顺序操作用步骤', { items: ['打开设置', '选择语言', '保存修改'] }],
  list: [
    '无序清单优先使用 list 组件。例如列举功能、新闻或要点。items 的每一项是字符串',
    { items: ['第一项', '第二项', '第三项'] },
  ],
}

export const formatStart = '<coder_answer_format>'
export const formatEnd = '</coder_answer_format>'

const instruction = [
  formatStart,
  '有合适的组件时，优先使用该组件。简单问答如果没有合适的组件，可以直接输出正文。用户明确要求纯文本时只写正文。按下面的使用场景选用组件，搜索后也一样。正文可补充说明，避免重复展示组件内容。只用已知事实。',
  '有序或无序清单都必须使用 steps 或 list 组件，不要用普通 Markdown 的 1. 或 - 条目输出清单。普通段落和标题仍可使用 Markdown。',
  '有多个带链接的来源时，使用一个 resources 组件列出来源。title 可用 [1] 来源标题，url 保留对应链接。正文按需保留引用编号，避免再输出独立的编号行、citation 组件或重复链接清单。',
  '项目分析、调研报告或复杂方案有结构化信息时，在最终答复中至少选用一个匹配的组件。用 summary 概括结论，用 table 展示模块与职责或多字段比较，用 steps 展示实施顺序。普通 Markdown 标题可组织章节，具体内容用适合的组件承载。',
  '每个组件单独放在一个 ```' +
    conversationMixedFence +
    ' 围栏里。围栏起止各占一行，里面只放一个合法 JSON 对象。type 和字段名沿用对应示例，数据改为本轮内容。',
  '按用户要求选择图片版式。单张本轮附件用 image，单张网络图片或需要同时查看、对比的多张图片用 imageGrid，明确要逐张浏览时用 carousel。图片可穿插在说明正文中，按内容分组，紧跟对应段落。超过 8 张按内容分成多个组件，图片组的列数由界面按宽度决定。只引用真实的本轮图片附件 ID 或已有的 HTTPS 图片直链。',
  'Codex 生图工具成功生成的图片会自动显示在回复里。说明图片内容即可。',
  ...Object.entries(mixedAnswerExamples).map(([type, [scene, fields]]) =>
    [
      scene + '。',
      '',
      '示例 JSON：' + JSON.stringify({ type, ...fields }),
    ].join('\n'),
  ),
  '用本轮已知信息回答。只输出所需组件，省略示例数据。若用户要求一个组件，输出一个就结束。',
  formatEnd,
].join('\n\n')

/** 提供全部混排组件的使用场景和示例。 */
export function conversationMixedInstruction() {
  return instruction
}
