import { readFileSync } from 'node:fs'

// 固定入口只解释已审核的文本操作。模型只能提供数据，不能提供脚本、文件名或正则表达式。
export const textTools = {
  unique: ['逐行去重', 'b\na\nb', 'b\na'],
  sort: ['逐行排序', 'b\na', 'a\nb'],
  count: ['统计非空行数', 'a\nb', '2'],
  frequencies: [
    '按行统计次数，输出制表符分隔表格',
    'a\nb\na',
    '内容\t次数\na\t2\nb\t1',
  ],
  urls: [
    '提取 HTTP 和 HTTPS 网址',
    '见 https://example.org',
    'https://example.org',
  ],
  split: ['按指定分隔符拆行', 'a,b', 'a\nb', ','],
  filter: ['保留包含指定文字的行', 'ab\ncd', 'ab', 'b'],
  trim: ['清理行首尾空白和空行', ' a \n\n b', 'a\nb'],
  join: ['按指定分隔符合并各行', 'a\nb', 'a,b', ','],
}

/** 在固定大小的纯文本上计算结果。
 * @param op 受信任操作名。
 * @param input 文本和可选的字面量参数。
 */
export function transform(op, input) {
  if (
    !Object.hasOwn(textTools, op) ||
    typeof input?.text !== 'string' ||
    input.text.length > 24000 ||
    Object.keys(input).some(
      (key) => !['text', 'arg', '_coderOperationId'].includes(key),
    )
  ) {
    throw new Error('文本输入无效或超过 24000 字')
  }
  const { text, arg = '' } = input

  if (
    typeof arg !== 'string' ||
    arg.length > 80 ||
    Boolean(arg) !== Boolean(textTools[op][3])
  ) {
    throw new Error('请核对分隔符或筛选文字')
  }
  const lines = text.split(new RegExp('\\r?\\n')).filter(Boolean)
  let result
  switch (op) {
    case 'unique':
      result = [...new Set(lines)].join('\n')
      break
    case 'sort':
      result = lines.sort().join('\n')
      break
    case 'count':
      result = String(lines.length)
      break
    case 'frequencies': {
      const counts = new Map()

      for (const line of lines) {
        counts.set(line, (counts.get(line) || 0) + 1)
      }

      result = [
        '内容\t次数',
        ...[...counts].map(([line, n]) => line + '\t' + n),
      ].join('\n')
      break
    }
    case 'urls':
      result = (
        text.match(new RegExp('https?:\\/\\/[^\\s，。；、！？"\'<>]+', 'gi')) ||
        []
      ).join('\n')
      break
    case 'split':
      result = text.split(arg).join('\n')
      break
    case 'filter':
      result = lines.filter((line) => line.includes(arg)).join('\n')
      break
    case 'trim':
      result = lines
        .map((line) => line.trim())
        .filter(Boolean)
        .join('\n')
      break
    case 'join':
      result = lines.join(arg)
      break
  }

  if (typeof result !== 'string' || result.length > 24000) {
    throw new Error('结果过长，请分批处理')
  }

  return { text: result }
}

/** 为已安装的单项能力提供同一个面板和 AI 操作。 */
export function createPlugin() {
  const manifest = JSON.parse(
    readFileSync(new URL('./plugin.json', import.meta.url), 'utf8'),
  )
  const key = manifest.id.slice('r-text-'.length)
  const [title, , , parameter] = textTools[key]
  const view = () => ({
    title,
    fields: [
      { key: 'text', type: 'textarea', label: '输入文本' },
      ...(parameter
        ? [
            {
              key: 'arg',
              type: 'text',
              label: key === 'filter' ? '筛选文字' : '分隔符',
              required: true,
            },
          ]
        : []),
    ],
    actions: [{ id: 'run', label: '运行' }],
  })
  const run = (name, input) => {
    if (name !== 'run') {
      throw new Error('操作无效')
    }

    return transform(key, input)
  }

  return {
    view,
    concurrentTools: true,
    invoke: (name, input) => ({
      ...view(),
      cards: [
        {
          id: 'result',
          title: '结果',
          text: run(name, input).text || '没有匹配内容',
        },
      ],
    }),
    tools: [
      {
        name: 'run',
        description: title + '。只处理传入文本，不读取文件。',
        inputSchema: {
          type: 'object',
          properties: {
            text: { type: 'string', maxLength: 24000 },
            ...(parameter ? { arg: { type: 'string', maxLength: 80 } } : {}),
          },
          required: parameter ? ['text', 'arg'] : ['text'],
          additionalProperties: false,
        },
        outputSchema: {
          type: 'object',
          properties: { text: { type: 'string' } },
          required: ['text'],
        },
      },
    ],
    callTool: run,
  }
}
