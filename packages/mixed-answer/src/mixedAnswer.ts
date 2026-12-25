export const mixedAnswerVersion = 1

const statusTones = ['neutral', 'success', 'warning', 'danger'] as const
export type MixedStatusTone = (typeof statusTones)[number]
const noticeTones = ['info', 'success', 'warning', 'danger'] as const
export type MixedNoticeTone = (typeof noticeTones)[number]

export type MixedImage = { alt: string; caption: string }
export type MixedImageSource = MixedImage &
  ({ assetId: string; url?: never } | { url: string; assetId?: never })
export type MixedImageSlide = MixedImageSource

type Block = { citations: number[] }
type Described = { description?: string }
export type MixedWorkflowGroup = { title: string; text: string }
export type MixedTreeItem = Described & { name: string; depth: number }
export type MixedProcessItem = Described & {
  title: string
  tone?: MixedNoticeTone
}
export type MixedResourceItem = Described & {
  title: string
  url?: string
  status?: { label: string; tone: MixedStatusTone }
}
export type MixedSummaryItem = {
  label: string
  value: string
  tone?: MixedNoticeTone
}
export type MixedAllocationItem = { label: string; value: number }
export type MixedMetricItem = {
  label: string
  value: number | string
  unit?: string | null
}
type TabBlock = Block &
  (
    | { type: 'markdown'; text: string }
    | {
        type: 'metric'
        label: string
        value: number | string
        unit: string | null
      }
    | { type: 'metrics'; items: MixedMetricItem[] }
    | { type: 'detail'; items: { label: string; value: string }[] }
    | { type: 'table'; headers: string[]; rows: string[][] }
    | { type: 'timeline'; events: { date: string; text: string }[] }
    | { type: 'status'; label: string; tone: MixedStatusTone }
    | { type: 'code'; language: string | null; text: string }
  )
export type MixedTab = { label: string } & (
  { text: string; blocks?: never } | { blocks: TabBlock[]; text?: never }
)
type MixedTabs = Block & {
  type: 'tabs'
  tabs: MixedTab[]
  title?: string
  subtitle?: string
  badge?: string
}
type CartesianKind = 'line' | 'bar'
type CategorySeries = { name: string; values: (number | null)[] }
type CategoryChart = { type: 'chart'; labels: string[]; unit: string } & (
  | { kind: CartesianKind | 'pie'; series: CategorySeries[] }
  | { kind: 'combo'; series: (CategorySeries & { kind: CartesianKind })[] }
)
type ScatterChart = {
  type: 'chart'
  kind: 'scatter'
  xLabel: string
  yLabel: string
  series: { name: string; points: [number, number][] }[]
}

export const toolStepLabels = {
  waiting: '等待中',
  running: '执行中',
  verified: '已核对',
  failed: '未完成',
  paused: '待继续',
} as const
export type MixedToolStep = {
  label: string
  state: keyof typeof toolStepLabels
  detail?: string
}

export const progressStepLabels = {
  pending: '等待开始',
  running: '进行中',
  completed: '已完成',
  failed: '未完成',
  cancelled: '已取消',
} as const
export const progressStepLimit = 90
export type MixedProgressStep = {
  text: string
  time?: string
  state?: keyof typeof progressStepLabels
}

export type MixedAnswerBlock = Block &
  (
    | TabBlock
    | { type: 'steps'; items: string[]; start?: number }
    | { type: 'list'; items: string[] }
    | { type: 'link'; label: string; url: string }
    | { type: 'quote'; text: string; attribution: string | null }
    | { type: 'citation' }
    | MixedTabs
    | { type: 'workflow'; language: string; groups: MixedWorkflowGroup[] }
    | { type: 'tree'; items: MixedTreeItem[] }
    | {
        type: 'process'
        variant: 'list' | 'cards'
        align?: 'start' | 'center'
        items: MixedProcessItem[]
      }
    | { type: 'resources'; items: MixedResourceItem[] }
    | { type: 'allocation'; unit: string | null; items: MixedAllocationItem[] }
    | { type: 'metrics'; items: MixedMetricItem[] }
    | { type: 'summary'; items: MixedSummaryItem[] }
    | { type: 'toolSteps'; items: MixedToolStep[] }
    | { type: 'progressSteps'; items: MixedProgressStep[] }
    | { type: 'reminder'; time: string; text: string }
    | { type: 'checklist'; items: { text: string; checked: boolean }[] }
    | {
        type: 'comparison'
        headings: string[]
        rows: { label: string; values: string[] }[]
      }
    | { type: 'notice'; title: string; text: string; tone: MixedNoticeTone }
    | {
        type: 'progress'
        label: string
        value: number
        total: number
        unit: string | null
      }
    | { type: 'accordion'; items: { title: string; text: string }[] }
    | ({ type: 'image'; assetId: string } & MixedImage)
    | { type: 'carousel'; slides: MixedImageSlide[] }
    | { type: 'imageGrid'; images: MixedImageSource[] }
    | {
        type: 'flowchart'
        nodes: ({
          id: string
          label: string
          tone?: MixedNoticeTone
        } & Described)[]
        edges: {
          from: string
          to: string
          label: string | null
          feedback?: boolean
        }[]
      }
    | CategoryChart
    | ScatterChart
  )

export interface MixedAnswerSection {
  heading: string | null
  blocks: MixedAnswerBlock[]
}

export interface MixedAnswer {
  version: typeof mixedAnswerVersion
  lead: string | null
  sections: MixedAnswerSection[]
}

/** Check that the supplied value is a plain JSON object.
 * @param value Untrusted wire data.
 */
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Check text length and reject blank labels and content.
 * @param value Untrusted text.
 * @param limit Maximum allowed UTF-16 length.
 */
function content(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && !!value.trim()
}

/** Validate an optional plain-text field.
 * @param value Model-provided field.
 * @param limit Maximum UTF-16 length.
 */
function optionalText(value: unknown, limit: number) {
  return value === undefined || content(value, limit)
}

/** Check a bounded array of plain objects.
 * @param value Model-provided list.
 * @param limit Maximum list length.
 * @param check Field validator for each item.
 */
function items(
  value: unknown,
  limit: number,
  check: (
    row: Record<string, unknown>,
    index: number,
    rows: unknown[],
  ) => boolean,
) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= limit &&
    value.every((row, index) => record(row) && check(row, index, value))
  )
}

/** Accept the same destinations for standalone and resource links.
 * @param url Untrusted destination.
 */
function validLink(url: unknown): url is string {
  return (
    content(url, 2000) &&
    new RegExp(
      '^(?:https?:\\/\\/[^/@\\s]+(?::\\d+)?(?:[/?#][^\\s<>]*)?|(?:file:\\/\\/|[a-z]:[\\\\/]|\\.{0,2}[\\\\/])[^\\r\\n<>]+)$',
      'i',
    ).test(url) &&
    !new RegExp('[\\\\%]').test(
      new RegExp('^https?:\\/\\/([^/?#]+)', 'i').exec(url)?.[1] ?? '',
    ) &&
    !new RegExp('^https?:\\/\\/[^/?#]*@', 'i').test(url)
  )
}

const tabTypes = new Set([
  'markdown',
  'metric',
  'metrics',
  'detail',
  'table',
  'timeline',
  'status',
  'code',
])

/** Check a nonempty list of text fields.
 * @param value Untrusted list.
 * @param count Maximum item count.
 * @param limit Maximum length per item.
 */
function texts(
  value: unknown,
  count: number,
  limit: number,
): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= count &&
    value.every((item) => content(item, limit))
  )
}

/** Validate an image reference before resolving attachment ownership.
 * @param value Untrusted image fields.
 */
function validImageSource(value: unknown): value is MixedImageSource {
  return (
    record(value) &&
    content(value.alt, 300) &&
    content(value.caption, 400) &&
    (value.url === undefined
      ? content(value.assetId, 180)
      : value.assetId === undefined &&
        content(value.url, 2000) &&
        new RegExp(
          '^https:\\/\\/[^/@\\\\%\\s?#<>]+(?:[/?#][^\\s<>]*)?$',
          'i',
        ).test(value.url))
  )
}

/** Validate cross-field constraints that a provider's schema cannot express.
 * @param value Untrusted block.
 */
function validBlock(value: unknown): value is MixedAnswerBlock {
  if (!record(value) || !Array.isArray(value.citations)) {
    return false
  }

  switch (value.type) {
    case 'markdown':
      return content(value.text, 10000)
    case 'steps':
      return (
        texts(value.items, 30, 1200) &&
        (value.start === undefined ||
          (typeof value.start === 'number' &&
            Number.isInteger(value.start) &&
            value.start >= 0 &&
            value.start <= 999_999_999))
      )
    case 'list':
      return texts(value.items, 30, 1200)
    case 'link':
      return content(value.label, 160) && validLink(value.url)
    case 'quote':
      return (
        content(value.text, 2400) &&
        (value.attribution === null || content(value.attribution, 160))
      )
    case 'code':
      return (
        content(value.text, 10000) &&
        (value.language === null ||
          (typeof value.language === 'string' &&
            new RegExp('^[\\w+.-]{1,30}$').test(value.language)))
      )
    case 'citation':
      return value.citations.length > 0
    case 'tabs':
      return (
        optionalText(value.title, 120) &&
        optionalText(value.subtitle, 240) &&
        optionalText(value.badge, 48) &&
        Array.isArray(value.tabs) &&
        value.tabs.length >= 2 &&
        value.tabs.length <= 6 &&
        value.tabs.every(
          (tab) =>
            record(tab) &&
            content(tab.label, 48) &&
            (tab.blocks === undefined
              ? content(tab.text, 1600)
              : tab.text === undefined &&
                items(
                  tab.blocks,
                  12,
                  (block) =>
                    typeof block.type === 'string' &&
                    tabTypes.has(block.type) &&
                    validBlock({ citations: [], ...block }),
                )),
        ) &&
        new Set(value.tabs.map(({ label }) => label.trim())).size ===
          value.tabs.length
      )
    case 'workflow':
      return (
        typeof value.language === 'string' &&
        new RegExp('^[\\w+.-]{1,30}$').test(value.language) &&
        items(
          value.groups,
          8,
          ({ title, text }) => content(title, 100) && content(text, 3000),
        )
      )
    case 'tree':
      return items(
        value.items,
        60,
        ({ name, depth, description }, index, rows) =>
          content(name, 160) &&
          !new RegExp('[\\r\\n]').test(name) &&
          optionalText(description, 240) &&
          typeof depth === 'number' &&
          Number.isInteger(depth) &&
          depth >= 0 &&
          depth <= 6 &&
          (index === 0
            ? depth === 0
            : depth <= (rows[index - 1] as MixedTreeItem).depth + 1),
      )
    case 'process':
      return (
        (value.variant === 'list' || value.variant === 'cards') &&
        (value.align === undefined ||
          value.align === 'start' ||
          (value.variant === 'cards' && value.align === 'center')) &&
        items(
          value.items,
          20,
          ({ title, description, tone }) =>
            content(title, 120) &&
            optionalText(description, 600) &&
            (tone === undefined ||
              noticeTones.some((option) => option === tone)),
        )
      )
    case 'resources':
      return items(
        value.items,
        20,
        ({ title, description, url, status }) =>
          content(title, 160) &&
          optionalText(description, 600) &&
          (url === undefined || validLink(url)) &&
          (status === undefined ||
            (record(status) &&
              content(status.label, 48) &&
              statusTones.some((tone) => tone === status.tone))),
      )
    case 'allocation':
      return (
        (value.unit === null || content(value.unit, 30)) &&
        items(
          value.items,
          16,
          ({ label, value: amount }) =>
            content(label, 100) &&
            typeof amount === 'number' &&
            Number.isFinite(amount) &&
            amount >= 0,
        ) &&
        Number.isFinite(
          (value.items as MixedAllocationItem[]).reduce(
            (sum, item) => sum + item.value,
            0,
          ),
        )
      )
    case 'metric':
      return (
        content(value.label, 100) &&
        (Number.isFinite(value.value) || content(value.value, 80)) &&
        (value.unit === null || content(value.unit, 30))
      )
    case 'metrics':
      return (
        Array.isArray(value.items) &&
        value.items.length > 0 &&
        value.items.length <= 8 &&
        value.items.every(
          (item) =>
            record(item) &&
            content(item.label, 100) &&
            (Number.isFinite(item.value) || content(item.value, 80)) &&
            (item.unit === undefined ||
              item.unit === null ||
              content(item.unit, 30)),
        )
      )
    case 'detail':
    case 'summary':
      return (
        Array.isArray(value.items) &&
        value.items.length > 0 &&
        value.items.length <= (value.type === 'summary' ? 12 : 16) &&
        value.items.every(
          (item) =>
            record(item) &&
            content(item.label, 100) &&
            content(item.value, 600) &&
            (value.type !== 'summary' ||
              item.tone === undefined ||
              noticeTones.some((tone) => tone === item.tone)),
        )
      )
    case 'toolSteps':
      return items(
        value.items,
        20,
        (item) =>
          content(item.label, 160) &&
          typeof item.state === 'string' &&
          Object.prototype.hasOwnProperty.call(toolStepLabels, item.state) &&
          optionalText(item.detail, 600),
      )
    case 'progressSteps':
      return items(
        value.items,
        progressStepLimit,
        (item) =>
          content(item.text, 600) &&
          optionalText(item.time, 80) &&
          (item.state === undefined ||
            (typeof item.state === 'string' &&
              Object.prototype.hasOwnProperty.call(
                progressStepLabels,
                item.state,
              ))),
      )
    case 'reminder':
      return content(value.time, 100) && content(value.text, 500)
    case 'checklist':
      return (
        Array.isArray(value.items) &&
        value.items.length > 0 &&
        value.items.length <= 20 &&
        value.items.every(
          (item) =>
            record(item) &&
            content(item.text, 600) &&
            typeof item.checked === 'boolean',
        )
      )
    case 'comparison': {
      const headings = value.headings

      return (
        texts(headings, 4, 100) &&
        headings.length >= 2 &&
        Array.isArray(value.rows) &&
        value.rows.length > 0 &&
        value.rows.length <= 16 &&
        value.rows.every(
          (row) =>
            record(row) &&
            content(row.label, 100) &&
            Array.isArray(row.values) &&
            row.values.length === headings.length &&
            row.values.every((item) => content(item, 600)),
        )
      )
    }
    case 'status':
      return (
        content(value.label, 100) &&
        statusTones.some((tone) => tone === value.tone)
      )
    case 'notice':
      return (
        content(value.title, 100) &&
        content(value.text, 1600) &&
        noticeTones.some((tone) => tone === value.tone)
      )
    case 'progress':
      return (
        content(value.label, 100) &&
        typeof value.value === 'number' &&
        Number.isFinite(value.value) &&
        typeof value.total === 'number' &&
        Number.isFinite(value.total) &&
        value.value >= 0 &&
        value.value <= value.total &&
        value.total > 0 &&
        (value.unit === null || content(value.unit, 30))
      )
    case 'accordion':
      return (
        Array.isArray(value.items) &&
        value.items.length > 0 &&
        value.items.length <= 8 &&
        value.items.every(
          (item) =>
            record(item) &&
            content(item.title, 100) &&
            content(item.text, 2400),
        )
      )
    case 'table': {
      const { headers, rows } = value

      return (
        texts(headers, 10, 100) &&
        Array.isArray(rows) &&
        rows.length > 0 &&
        rows.every(
          (row) =>
            texts(row, headers.length, 600) && row.length === headers.length,
        )
      )
    }
    case 'image':
      return (
        content(value.assetId, 180) &&
        content(value.alt, 300) &&
        content(value.caption, 400)
      )
    case 'carousel':
    case 'imageGrid': {
      const images = value.type === 'carousel' ? value.slides : value.images

      return (
        Array.isArray(images) &&
        images.length > 0 &&
        images.length <= 8 &&
        images.every(validImageSource)
      )
    }
    case 'timeline':
      return (
        Array.isArray(value.events) &&
        value.events.length > 0 &&
        value.events.length <= 30 &&
        value.events.every(
          (event) =>
            record(event) &&
            content(event.date, 80) &&
            content(event.text, 600),
        )
      )
    case 'flowchart': {
      const { nodes, edges } = value

      if (
        !Array.isArray(nodes) ||
        nodes.length < 2 ||
        nodes.length > 20 ||
        !nodes.every(
          (node) =>
            record(node) &&
            content(node.id, 80) &&
            content(node.label, 120) &&
            optionalText(node.description, 240) &&
            (node.tone === undefined ||
              noticeTones.some((tone) => tone === node.tone)),
        ) ||
        !Array.isArray(edges) ||
        edges.length < 1 ||
        edges.length > 40
      ) {
        return false
      }

      const ids = new Set(nodes.map(({ id }) => id))

      return (
        ids.size === nodes.length &&
        edges.every(
          (edge) =>
            record(edge) &&
            ids.has(edge.from) &&
            ids.has(edge.to) &&
            (edge.label === null || content(edge.label, 80)) &&
            (edge.feedback === undefined || typeof edge.feedback === 'boolean'),
        )
      )
    }
    case 'chart': {
      const { kind, series } = value

      if (!Array.isArray(series) || !series.length || series.length > 6) {
        return false
      }

      if (kind === 'scatter') {
        return (
          content(value.xLabel, 80) &&
          content(value.yLabel, 80) &&
          series.every(
            (item) =>
              record(item) &&
              content(item.name, 80) &&
              Array.isArray(item.points) &&
              item.points.length > 0 &&
              item.points.length <= 60 &&
              item.points.every(
                (point) =>
                  Array.isArray(point) &&
                  point.length === 2 &&
                  point.every(Number.isFinite),
              ),
          )
        )
      }

      const { labels, unit } = value
      const aligned =
        texts(labels, 60, 80) &&
        content(unit, 40) &&
        series.every(
          (item) =>
            record(item) &&
            content(item.name, 80) &&
            Array.isArray(item.values) &&
            item.values.length === labels.length &&
            item.values.every(
              (point) => point === null || Number.isFinite(point),
            ),
        )

      if (!aligned) {
        return false
      }

      switch (kind) {
        case 'pie':
          return (
            series.length === 1 &&
            series[0].values.every(
              (point: number | null) => point === null || point >= 0,
            ) &&
            series[0].values.some(
              (point: number | null) => point !== null && point > 0,
            )
          )
        case 'combo':
          return (
            series.every(
              (item) =>
                (item.kind === 'line' || item.kind === 'bar') &&
                item.values.some((point: unknown) => point !== null),
            ) && new Set(series.map((item) => item.kind)).size === 2
          )
        case 'line':
        case 'bar':
          return series.some(({ values }) =>
            values.some((point: unknown) => point !== null),
          )
        default:
          return false
      }
    }
    default:
      return false
  }
}

/** Find or remove bare numbered source markers, leaving ordinary Markdown links intact.
 * @param value Text containing potential references.
 * @param accept Check whether a source belongs to this response.
 */
export function mixedAnswerReferences(
  value: string,
  accept: (number: number) => boolean,
) {
  const numbers = new Set<number>()
  const text = value.replace(
    new RegExp(
      '(`+)[\\s\\S]*?\\1|!?\\[[^\\]\\n]*\\]\\([^\\n]*?\\)|\\[(\\d+)\\](?![\\d([])',
      'g',
    ),
    (marker, _code, digits, offset) => {
      if (
        digits === undefined ||
        value[offset - 1] === '!' ||
        value[offset - 1] === '\\'
      ) {
        return marker
      }

      const number = Number(digits)

      if (accept(number)) {
        numbers.add(number)

        return marker
      }

      return ''
    },
  )

  return { text, numbers: [...numbers] }
}

/** Reconstruct a block from approved fields and co-locate its source references.
 * @param block Shape-checked model block.
 * @param reference Removes invalid source markers from text.
 * @param allowedCitations Source numbers allowed in this answer.
 * @param allowedLinks Optional authoritative destinations.
 */
function cleanBlock(
  block: MixedAnswerBlock,
  reference: (text: string) => { text: string; numbers: number[] },
  allowedCitations: ReadonlySet<number>,
  allowedLinks?: ReadonlySet<string>,
): MixedAnswerBlock {
  const citations = new Set(
    block.citations.filter((number) => allowedCitations.has(number)),
  )
  const clean = (text: string) => {
    const result = reference(text)

    result.numbers.forEach((number) => citations.add(number))

    return result.text.trim()
  }
  const base = { citations: [] as number[] }
  const optional = (text?: string) => (text && clean(text)) || undefined
  let checked: MixedAnswerBlock

  switch (block.type) {
    case 'markdown':
      checked = { ...base, type: block.type, text: clean(block.text) }
      break
    case 'quote':
      checked = {
        ...base,
        type: block.type,
        text: clean(block.text),
        attribution: (block.attribution && clean(block.attribution)) || null,
      }
      break
    case 'code':
      checked = {
        ...base,
        type: block.type,
        language: block.language,
        text: block.text,
      }
      break
    case 'citation':
      checked = { ...base, type: block.type }
      break
    case 'tabs':
      checked = {
        ...base,
        type: block.type,
        title: optional(block.title),
        subtitle: optional(block.subtitle),
        badge: optional(block.badge),
        tabs: block.tabs.map(({ label, text, blocks }) =>
          blocks
            ? {
                label: clean(label),
                blocks: blocks
                  .map(
                    (child) =>
                      cleanBlock(
                        { ...child, citations: child.citations ?? [] },
                        reference,
                        allowedCitations,
                      ) as TabBlock,
                  )
                  .filter(validBlock),
              }
            : { label: clean(label), text: clean(text) },
        ),
      }
      break
    case 'workflow':
      checked = {
        ...base,
        type: block.type,
        language: block.language,
        groups: block.groups.map(({ title, text }) => ({
          title: clean(title),
          text,
        })),
      }
      break
    case 'tree':
      checked = {
        ...base,
        type: block.type,
        items: block.items.map(({ name, depth, description }) => ({
          name: name.trim(),
          depth,
          description: optional(description),
        })),
      }
      break
    case 'process':
      checked = {
        ...base,
        type: block.type,
        variant: block.variant,
        align: block.align,
        items: block.items.map(({ title, description, tone }) => ({
          title: clean(title),
          description: optional(description),
          tone,
        })),
      }
      break
    case 'resources':
      checked = {
        ...base,
        type: block.type,
        items: block.items.map(({ title, description, url, status }) => {
          const label = title.trim()
          const number =
            url && new RegExp('^\\[\\d{1,4}\\]\\s+').exec(label)?.[0]

          return {
            title: number
              ? number + clean(label.slice(number.length))
              : clean(label),
            description: optional(description),
            url:
              url && (!allowedLinks || allowedLinks.has(url)) ? url : undefined,
            status: status && { label: clean(status.label), tone: status.tone },
          }
        }),
      }
      break
    case 'allocation':
      checked = {
        ...base,
        type: block.type,
        unit: optional(block.unit ?? undefined) ?? null,
        items: block.items.map(({ label, value }) => ({
          label: clean(label),
          value,
        })),
      }
      break
    case 'metric':
      checked = {
        ...base,
        type: block.type,
        label: clean(block.label),
        value:
          typeof block.value === 'number' ? block.value : clean(block.value),
        unit: (block.unit && clean(block.unit)) || null,
      }
      break
    case 'metrics':
      checked = {
        ...base,
        type: block.type,
        items: block.items.map(({ label, value, unit }) => ({
          label: clean(label),
          value: typeof value === 'number' ? value : clean(value),
          ...(unit !== undefined && { unit: (unit && clean(unit)) || null }),
        })),
      }
      break
    case 'detail':
      checked = {
        ...base,
        type: block.type,
        items: block.items.map(({ label, value }) => ({
          label: clean(label),
          value: clean(value),
        })),
      }
      break
    case 'summary':
      checked = {
        ...base,
        type: block.type,
        items: block.items.map(({ label, value, tone }) => ({
          label: clean(label),
          value: clean(value),
          ...(tone && { tone }),
        })),
      }
      break
    case 'toolSteps':
      checked = {
        ...base,
        type: block.type,
        items: block.items.map(({ label, state, detail }) => ({
          label: clean(label),
          state,
          ...(detail && { detail: clean(detail) }),
        })),
      }
      break
    case 'progressSteps':
      checked = {
        ...base,
        type: block.type,
        items: block.items.map(({ text, time, state }) => ({
          text: clean(text),
          ...(time && { time: clean(time) }),
          ...(state && { state }),
        })),
      }
      break
    case 'reminder':
      checked = {
        ...base,
        type: block.type,
        time: clean(block.time),
        text: clean(block.text),
      }
      break
    case 'checklist':
      checked = {
        ...base,
        type: block.type,
        items: block.items.map(({ text, checked }) => ({
          text: clean(text),
          checked,
        })),
      }
      break
    case 'comparison':
      checked = {
        ...base,
        type: block.type,
        headings: block.headings.map(clean),
        rows: block.rows.map(({ label, values }) => ({
          label: clean(label),
          values: values.map(clean),
        })),
      }
      break
    case 'status':
      checked = {
        ...base,
        type: block.type,
        label: clean(block.label),
        tone: block.tone,
      }
      break
    case 'notice':
      checked = {
        ...base,
        type: block.type,
        title: clean(block.title),
        text: clean(block.text),
        tone: block.tone,
      }
      break
    case 'progress':
      checked = {
        ...base,
        type: block.type,
        label: clean(block.label),
        value: block.value,
        total: block.total,
        unit: (block.unit && clean(block.unit)) || null,
      }
      break
    case 'accordion':
      checked = {
        ...base,
        type: block.type,
        items: block.items.map(({ title, text }) => ({
          title: clean(title),
          text: clean(text),
        })),
      }
      break
    case 'link':
      checked = {
        ...base,
        type: block.type,
        label: clean(block.label),
        url: block.url,
      }
      break
    case 'steps':
      checked = {
        ...base,
        type: block.type,
        items: block.items.map(clean),
        ...(block.start !== undefined && { start: block.start }),
      }
      break
    case 'list':
      checked = { ...base, type: block.type, items: block.items.map(clean) }
      break
    case 'table':
      checked = {
        ...base,
        type: block.type,
        headers: block.headers.map(clean),
        rows: block.rows.map((row) => row.map(clean)),
      }
      break
    case 'image':
      checked = {
        ...base,
        type: block.type,
        assetId: block.assetId,
        alt: clean(block.alt),
        caption: clean(block.caption),
      }
      break
    case 'carousel':
    case 'imageGrid': {
      const images = (
        block.type === 'carousel' ? block.slides : block.images
      ).map(({ assetId, url, alt, caption }) => ({
        ...(assetId === undefined ? { url: url! } : { assetId }),
        alt: clean(alt),
        caption: clean(caption),
      }))

      checked =
        block.type === 'carousel'
          ? { ...base, type: block.type, slides: images }
          : { ...base, type: block.type, images }
      break
    }
    case 'timeline':
      checked = {
        ...base,
        type: block.type,
        events: block.events.map(({ date, text }) => ({
          date: clean(date),
          text: clean(text),
        })),
      }
      break
    case 'flowchart':
      checked = {
        ...base,
        type: block.type,
        nodes: block.nodes.map(({ id, label, description, tone }) => ({
          id,
          label: clean(label),
          ...(description && { description: optional(description) }),
          ...(tone && { tone }),
        })),
        edges: block.edges.map(({ from, to, label, feedback }) => ({
          from,
          to,
          label: (label && clean(label)) || null,
          ...(feedback !== undefined && { feedback }),
        })),
      }
      break
    case 'chart':
      if (block.kind === 'scatter') {
        checked = {
          ...base,
          type: block.type,
          kind: block.kind,
          xLabel: clean(block.xLabel),
          yLabel: clean(block.yLabel),
          series: block.series.map(({ name, points }) => ({
            name: clean(name),
            points,
          })),
        }
        break
      }

      checked = {
        ...base,
        type: block.type,
        labels: block.labels.map(clean),
        unit: clean(block.unit),
        ...(block.kind === 'combo'
          ? {
              kind: block.kind,
              series: block.series.map(({ kind, name, values }) => ({
                kind,
                name: clean(name),
                values,
              })),
            }
          : {
              kind: block.kind,
              series: block.series.map(({ name, values }) => ({
                name: clean(name),
                values,
              })),
            }),
      }
      break
  }

  checked.citations = [...citations]

  return checked
}

/** Validate a versioned answer at the application or client boundary.
 * @param value Untrusted application payload.
 * @param allowedCitations Source numbers available for this answer.
 * @param allowedImages Optional authoritative list of image IDs.
 * @param allowedLinks Optional authoritative list of link destinations.
 */
export function validateMixedAnswer(
  value: unknown,
  allowedCitations: ReadonlySet<number>,
  allowedImages: ReadonlySet<string> = new Set(),
  allowedLinks?: ReadonlySet<string>,
): MixedAnswer | undefined {
  if (
    !record(value) ||
    value.version !== mixedAnswerVersion ||
    (value.lead !== null && !content(value.lead, 2400)) ||
    !Array.isArray(value.sections) ||
    value.sections.length > 16
  ) {
    return
  }

  const reference = (text: string) =>
    mixedAnswerReferences(text, (number) => allowedCitations.has(number))
  const lead =
    value.lead === null ? null : reference(value.lead).text.trim() || null
  const sections: MixedAnswerSection[] = []
  const ownedImage = ({ assetId }: MixedImageSource) =>
    assetId === undefined || allowedImages.has(assetId)

  for (const section of value.sections) {
    if (
      !record(section) ||
      (section.heading !== null && !content(section.heading, 160)) ||
      !Array.isArray(section.blocks) ||
      section.blocks.length > 24
    ) {
      continue
    }

    const blocks: MixedAnswerBlock[] = []

    for (const block of section.blocks) {
      if (
        !validBlock(block) ||
        (block.type === 'image' && !allowedImages.has(block.assetId)) ||
        (block.type === 'link' && allowedLinks && !allowedLinks.has(block.url))
      ) {
        continue
      }

      let owned = block

      if (block.type === 'carousel') {
        owned = { ...block, slides: block.slides.filter(ownedImage) }
      } else if (block.type === 'imageGrid') {
        owned = { ...block, images: block.images.filter(ownedImage) }
      }

      const checked = cleanBlock(
        owned,
        reference,
        allowedCitations,
        allowedLinks,
      )

      if (validBlock(checked)) {
        blocks.push(checked)
      }
    }

    if (blocks.length) {
      sections.push({
        heading:
          (section.heading && reference(section.heading).text.trim()) || null,
        blocks,
      })
    }
  }

  return lead || sections.length
    ? { version: mixedAnswerVersion, lead, sections }
    : undefined
}

/** Collect the attachments displayed directly in a mixed reply.
 * @param answer Validated reply.
 */
export function mixedAnswerImageIds(answer: MixedAnswer) {
  const ids = new Set<string>()

  for (const { blocks } of answer.sections) {
    for (const block of blocks) {
      if (block.type === 'image') {
        ids.add(block.assetId)
      } else if (block.type === 'carousel' || block.type === 'imageGrid') {
        const images = block.type === 'carousel' ? block.slides : block.images

        for (const { assetId } of images) {
          if (assetId !== undefined) {
            ids.add(assetId)
          }
        }
      }
    }
  }

  return ids
}

/** List source numbers used by the validated answer.
 * @param answer Normalized presentation.
 */
export function mixedAnswerCitationNumbers(answer: MixedAnswer) {
  return [
    ...new Set([
      ...mixedAnswerReferences(answer.lead ?? '', () => true).numbers,
      ...answer.sections.flatMap(({ heading, blocks }) => [
        ...mixedAnswerReferences(heading ?? '', () => true).numbers,
        ...blocks.flatMap((block) => [
          ...block.citations,
          ...(block.type === 'tabs'
            ? block.tabs.flatMap(
                (tab) =>
                  tab.blocks?.flatMap(({ citations }) => citations) ?? [],
              )
            : []),
        ]),
      ]),
    ]),
  ]
}
