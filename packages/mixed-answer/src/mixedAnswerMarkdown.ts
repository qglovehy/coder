import {
  progressStepLabels,
  toolStepLabels,
  type MixedAnswer,
  type MixedAnswerBlock,
} from './mixedAnswer.js'

const thousands = new RegExp('\\B(?=(\\d{3})+(?!\\d))', 'g')
const trailingZeros = new RegExp('0+$')

/** 显示固定的小数点和千位分隔符，兼容缺少本地化数字 API 的 App。
 * @param value 要展示的数字。
 * @param minFraction 至少保留的小数位数。
 * @param maxFraction 最多保留的小数位数，省略时保留原精度。
 */
export function formatDecimal(
  value: number,
  minFraction = 0,
  maxFraction?: number,
) {
  if (!Number.isFinite(value)) {
    return String(value)
  }
  const [coefficient, exponent = '0'] = String(Math.abs(value)).split('e')
  const [whole, decimals = ''] = coefficient.split('.')
  const position = whole.length + Number(exponent)
  const digits = whole + decimals
  let integer = digits
    .slice(0, Math.max(0, position))
    .padEnd(Math.max(1, position), '0')
  let fraction =
    '0'.repeat(Math.max(0, -position)) + digits.slice(Math.max(0, position))

  if (maxFraction !== undefined && fraction.length > maxFraction) {
    const roundUp = Number(fraction[maxFraction]) >= 5

    fraction = fraction.slice(0, maxFraction)

    if (roundUp) {
      const kept = integer + fraction
      let index = kept.length - 1

      while (kept[index] === '9') {
        index--
      }
      const rounded =
        kept.slice(0, Math.max(0, index)) +
        (index < 0 ? '1' : String(Number(kept[index]) + 1)) +
        '0'.repeat(kept.length - 1 - index)
      const split = rounded.length - maxFraction

      integer = rounded.slice(0, split)

      fraction = rounded.slice(split)
    }
  }

  fraction = fraction.replace(trailingZeros, '').padEnd(minFraction, '0')
  const sign = value < 0 || Object.is(value, -0) ? '-' : ''

  return (
    sign + integer.replace(thousands, ',') + (fraction ? '.' + fraction : '')
  )
}

/** Format allocation rows and the sum consistently for display and copy.
 * @param value Numeric amount in the given unit.
 * @param unit Optional unit of measure.
 */
export function mixedAllocationValue(value: number, unit: string | null) {
  const amount = formatDecimal(Number(value.toPrecision(15)))

  return amount + (unit ? ' ' + unit : '')
}

/** Escape plain structured data for display as Markdown.
 * @param text Text from a structured field.
 */
function literal(text: string) {
  return text
    .replace(new RegExp('[&<>{}\\\\`*_~|[\\]#!]', 'g'), (character) =>
      character === '|'
        ? '&#124;'
        : character === '[' || character === ']'
          ? character
          : '&#' + character.charCodeAt(0) + ';',
    )
    .replace(new RegExp('\\s*\\n\\s*', 'g'), ' ')
}

/** Make a readable Markdown table with escaped cells.
 * @param headers Column names.
 * @param rows Row values in the same order.
 */
function table(headers: string[], rows: string[][]) {
  return [headers, headers.map(() => '---'), ...rows]
    .map((row) => '| ' + row.map(literal).join(' | ') + ' |')
    .join('\n')
}

/** Read chart data as a matrix for both display and fallback.
 * @param block Validated chart data.
 */
export function mixedChartTable(
  block: Extract<MixedAnswerBlock, { type: 'chart' }>,
) {
  if (block.kind === 'scatter') {
    return {
      headers: ['系列', block.xLabel, block.yLabel],
      rows: block.series.flatMap(({ name, points }) =>
        points.map(([x, y]) => [name, String(x), String(y)]),
      ),
    }
  }

  return {
    headers: [
      '类别',
      ...block.series.map(({ name }) => name + '（' + block.unit + '）'),
    ],
    rows: block.labels.map((label, index) => [
      label,
      ...block.series.map(({ values }) => values[index]?.toString() ?? '—'),
    ]),
  }
}

/** Convert a block to readable text, including branches and missing values.
 * @param block Validated block.
 * @param start First step number within the current section.
 */
export function mixedBlockMarkdown(block: MixedAnswerBlock, start = 1): string {
  switch (block.type) {
    case 'markdown':
      return block.text
    case 'steps':
      return block.items
        .map((item, index) => (block.start ?? start) + index + '. ' + literal(item))
        .join('\n')
    case 'list':
      return block.items.map((item) => '- ' + literal(item)).join('\n')
    case 'link':
      return (
        '[' +
        literal(block.label)
          .replace(new RegExp('\\[', 'g'), '&#91;')
          .replace(new RegExp('\\]', 'g'), '&#93;') +
        '](<' +
        block.url +
        '>)'
      )
    case 'quote':
      return [
        ...block.text.split('\n').map((line) => '> ' + literal(line)),
        ...(block.attribution
          ? ['>', '> — ' + literal(block.attribution)]
          : []),
      ].join('\n')
    case 'code': {
      const fence = '`'.repeat(
        Math.max(
          3,
          ...[...block.text.matchAll(new RegExp('`+', 'g'))].map(
            ([run]) => run.length + 1,
          ),
        ),
      )

      return fence + (block.language ?? '') + '\n' + block.text + '\n' + fence
    }
    case 'citation':
      return ''
    case 'tabs':
      return [
        ...[block.title, block.subtitle, block.badge]
          .filter((text): text is string => !!text)
          .map(literal),
        ...block.tabs.map(
          ({ label, text, blocks }) =>
            '### ' +
            literal(label) +
            '\n\n' +
            (blocks
              ? mixedAnswerMarkdown({
                  version: 1,
                  lead: null,
                  sections: [{ heading: null, blocks }],
                })
              : text.split(new RegExp('\\r?\\n')).map(literal).join('\n')),
        ),
      ].join('\n\n')
    case 'workflow':
      return block.groups
        .map(
          ({ title, text }) =>
            '### ' +
            literal(title) +
            '\n\n' +
            mixedBlockMarkdown({
              type: 'code',
              language: block.language,
              text,
              citations: [],
            }),
        )
        .join('\n\n')
    case 'tree':
      return block.items
        .map(
          ({ name, depth, description }) =>
            '  '.repeat(depth) +
            '- ' +
            literal(name) +
            (description ? ' · ' + literal(description) : ''),
        )
        .join('\n')
    case 'process':
      return block.items
        .map(
          ({ title, description }, index) =>
            index +
            1 +
            '. **' +
            literal(title) +
            '**' +
            (description ? ' · ' + literal(description) : ''),
        )
        .join('\n')
    case 'resources':
      return block.items
        .map(
          ({ title, description, url, status }) =>
            '- ' +
            (url
              ? mixedBlockMarkdown({
                  type: 'link',
                  label: title,
                  url,
                  citations: [],
                })
              : literal(title)) +
            (description ? ' · ' + literal(description) : '') +
            (status ? '（' + literal(status.label) + '）' : ''),
        )
        .join('\n')
    case 'allocation': {
      const total = block.items.reduce((sum, item) => sum + item.value, 0)

      return table(
        ['项目', '分配'],
        [
          ...block.items.map(({ label, value }) => [
            label,
            mixedAllocationValue(value, block.unit),
          ]),
          ['合计', mixedAllocationValue(total, block.unit)],
        ],
      )
    }
    case 'metric':
      return (
        '**' +
        literal(block.label) +
        '** · ' +
        literal(String(block.value)) +
        (block.unit ? ' ' + literal(block.unit) : '')
      )
    case 'metrics':
      return table(
        ['读数', '数值'],
        block.items.map(({ label, value, unit }) => [
          label,
          String(value) + (unit ? ' ' + unit : ''),
        ]),
      )
    case 'detail':
      return table(
        ['字段', '值'],
        block.items.map(({ label, value }) => [label, value]),
      )
    case 'summary':
      return table(
        ['项目', '值'],
        block.items.map(({ label, value }) => [label, value]),
      )
    case 'toolSteps':
      return block.items
        .map(
          ({ label, state, detail }) =>
            '- ' +
            toolStepLabels[state] +
            ' · ' +
            literal(label) +
            (detail ? ' — ' + literal(detail) : ''),
        )
        .join('\n')
    case 'reminder':
      return (
        '**提醒草稿** · ' + literal(block.time) + '\n\n' + literal(block.text)
      )
    case 'checklist':
      return block.items
        .map(
          ({ text, checked }) =>
            '- [' + (checked ? 'x' : ' ') + '] ' + literal(text),
        )
        .join('\n')
    case 'comparison':
      return table(
        ['项目', ...block.headings],
        block.rows.map(({ label, values }) => [label, ...values]),
      )
    case 'status':
      return '**状态** · ' + literal(block.label)
    case 'notice':
      return (
        '**' +
        literal(block.title) +
        '**\n\n' +
        block.text.split(new RegExp('\\r?\\n')).map(literal).join('\n')
      )
    case 'progress':
      return (
        '**' +
        literal(block.label) +
        '** · ' +
        block.value +
        ' / ' +
        block.total +
        (block.unit ? ' ' + literal(block.unit) : '') +
        '（' +
        Math.round((block.value / block.total) * 100) +
        '%）'
      )
    case 'accordion':
      return block.items
        .map(
          ({ title, text }) =>
            '### ' +
            literal(title) +
            '\n\n' +
            text.split(new RegExp('\\r?\\n')).map(literal).join('\n'),
        )
        .join('\n\n')
    case 'table':
      return table(block.headers, block.rows)
    case 'image':
      return '图片：' + literal(block.alt) + '。' + literal(block.caption)
    case 'carousel':
    case 'imageGrid':
      return (block.type === 'carousel' ? block.slides : block.images)
        .map(
          ({ url, alt, caption }) =>
            '- ' +
            (url ? '[' + literal(alt) + '](<' + url + '>)' : literal(alt)) +
            ' · ' +
            literal(caption),
        )
        .join('\n')
    case 'timeline':
      return block.events
        .map(
          ({ date, text }) => '- **' + literal(date) + '** · ' + literal(text),
        )
        .join('\n')
    case 'progressSteps':
      return block.items
        .map(
          ({ text, time, state }) =>
            '- ' +
            [
              time && literal(time),
              state && progressStepLabels[state],
              literal(text),
            ]
              .filter(Boolean)
              .join(' · '),
        )
        .join('\n')
    case 'flowchart': {
      const nodes = new Map(
        block.nodes.map(({ id, label }) => [id, literal(label)]),
      )
      const connected = new Set(
        block.edges.flatMap(({ from, to }) => [from, to]),
      )

      return [
        ...block.edges.map(
          ({ from, to, label, feedback }) =>
            '- ' +
            nodes.get(from) +
            ' → ' +
            nodes.get(to) +
            (label ? '（' + literal(label) + '）' : feedback ? '（返回）' : ''),
        ),
        ...block.nodes
          .filter(({ id }) => !connected.has(id))
          .map(({ label }) => '- ' + literal(label)),
        ...block.nodes.flatMap(({ label, description }) =>
          description
            ? ['- **' + literal(label) + '** · ' + literal(description)]
            : [],
        ),
      ].join('\n')
    }
    case 'chart': {
      const data = mixedChartTable(block)

      return table(data.headers, data.rows)
    }
  }
}

/** Serialize the answer for copy, notes and older applications.
 * @param answer Validated presentation.
 */
export function mixedAnswerMarkdown(answer: MixedAnswer) {
  const output = answer.lead ? [answer.lead] : []

  for (const section of answer.sections) {
    if (section.heading) {
      output.push('## ' + literal(section.heading))
    }
    let step = 1

    for (const block of section.blocks) {
      const markdown = mixedBlockMarkdown(block, step)

      if (markdown) {
        output.push(markdown)
      }

      if (block.citations.length) {
        output.push(
          block.citations.map((number) => '[' + number + ']').join(' '),
        )
      }

      if (block.type === 'steps') {
        step = (block.start ?? step) + block.items.length
      }
    }
  }

  return output.join('\n\n')
}
