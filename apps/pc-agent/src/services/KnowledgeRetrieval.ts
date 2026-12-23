import {
  isKnowledgeEntryCategory,
  isKnowledgeProfileCategory,
  knowledgeCategories,
  knowledgeEntryCategories,
  knowledgeSourceCategory,
  knowledgeSourceCategoryLabel,
  knowledgeSourceTypes,
  type ConversationKnowledgeModule,
  type ConversationKnowledgeScope,
  type KnowledgeCategory,
  type KnowledgeSource,
} from '@coder/protocol/personalKnowledge'
import type { KnowledgeSources } from './KnowledgeSources'
import {
  knowledgeDocumentTitle,
  type KnowledgeReports,
} from './KnowledgeReports'
import { knowledgeTextField, readKnowledgeText } from './KnowledgeStorage'
import { folderMaterials } from './KnowledgeFolders'

const conversationModules: ConversationKnowledgeModule[] = [
  { id: 'sources', title: '收录资料', group: 'sources' },
  { id: 'chatTurn', title: knowledgeSourceTypes.chatTurn, group: 'sources' },
  ...Object.entries(knowledgeEntryCategories).map(([id, title]) => ({
    id,
    title,
    group: 'notes' as const,
  })),
  { id: 'daily', title: '每日总结', group: 'notes' },
  { id: 'profile', title: '已发布的个人画像', group: 'profile' },
]

/** Identify a selectable source subtype consistently for both the catalog and retrieval.
 * @param type Persisted source type.
 */
function sourceTypeModule(type: KnowledgeSource['type']) {
  return 'source:' + knowledgeSourceCategory(type)
}

/** Match a search term against metadata before attempting to open a body.
 * @param item Source or published entry metadata.
 * @param query Lowercase search term.
 */
export function knowledgeMetadataMatches(
  item: Pick<KnowledgeSource, 'title' | 'url'>,
  query: string,
) {
  return (
    item.title.toLowerCase().includes(query) ||
    Boolean(item.url?.toLowerCase().includes(query))
  )
}

/** Search stored materials and apply the same conversation scope to registration and retrieval. */
export class KnowledgeRetrieval {
  /** Use the current sources and published notes for every read.
   * @param sources Registered source storage.
   * @param reports Published documents and their body locations.
   */
  constructor(
    private sources: KnowledgeSources,
    private reports: KnowledgeReports,
  ) {}

  /** List selectable content modules and registered project folders. */
  modules(): ConversationKnowledgeModule[] {
    return [
      ...conversationModules,
      ...(Object.keys(knowledgeSourceTypes) as KnowledgeSource['type'][])
        .filter(
          (type) =>
            type !== 'chatTurn' && type === knowledgeSourceCategory(type),
        )
        .map((type) => ({
          id: sourceTypeModule(type),
          title: knowledgeSourceCategoryLabel(type),
          group: 'sources' as const,
          parentId: 'sources',
        })),
      ...(Object.keys(knowledgeCategories) as KnowledgeCategory[])
        .filter(isKnowledgeProfileCategory)
        .map((category) => ({
          id: 'profile:' + category,
          title: knowledgeCategories[category],
          group: 'profile' as const,
          parentId: 'profile',
        })),
      ...this.sources
        .list()
        .flatMap(({ folder, id, title }) =>
          folder
            ? [{ id: 'folder:' + id, title, group: 'sources' as const }]
            : [],
        ),
    ]
  }

  /** Validate a scope against the local catalog at save time.
   * @param value Explicit list of module IDs, or the dynamic all selection.
   */
  scope(value: unknown): ConversationKnowledgeScope {
    if (value === 'all') {
      return value
    }

    if (!Array.isArray(value) || value.length > 2000) {
      throw new Error('知识库范围无效，请重新选择')
    }

    const ids = new Set(this.modules().map(({ id }) => id))

    if (value.some((id) => typeof id !== 'string' || !ids.has(id))) {
      throw new Error('知识库范围已变化，请重新选择')
    }

    return [...new Set<string>(value)]
  }

  /** Get excerpts from registered imports and published Markdown.
   * @param modules Optional conversation scope checked before reading any bodies.
   * @param deadline Optional shared monotonic time limit for automatic retrieval.
   */
  async *materials(
    modules: ConversationKnowledgeScope = 'all',
    deadline = Infinity,
  ) {
    const allowed = modules === 'all' ? undefined : new Set(modules)

    const materials =
      !allowed ||
      [...allowed].some(
        (id) =>
          id === 'sources' ||
          id === 'chatTurn' ||
          id.startsWith('folder:') ||
          id.startsWith('source:'),
      )
        ? this.sources.list()
        : []

    for (const source of materials) {
      const { id, title, date, type, bytes, folder } = source

      if (performance.now() >= deadline) {
        return
      }

      const module = folder
        ? 'folder:' + id
        : type === 'chatTurn'
          ? 'chatTurn'
          : 'sources'

      const categoryModule = sourceTypeModule(type)

      if (
        allowed &&
        !allowed.has(module) &&
        (module !== 'sources' || !allowed.has(categoryModule))
      ) {
        continue
      }

      const text = bytes
        ? await readKnowledgeText(this.sources.bodyPath(source))
        : ''

      if (text === undefined) {
        continue
      }

      yield {
        id,
        title,
        date,
        kind: 'source' as const,
        category: knowledgeSourceTypes[type],
        text,
      }

      const root = this.sources.folderPath(source)

      if (root) {
        for await (const item of folderMaterials(root, 500, deadline)) {
          yield {
            ...item,
            id,
            kind: 'folderFile' as const,
            category: '项目文件 · ' + title,
          }
        }
      }
    }

    if (
      allowed &&
      ![...allowed].some((id) => id.startsWith('profile:')) &&
      !conversationModules.some(
        ({ id, group }) => group !== 'sources' && allowed.has(id),
      )
    ) {
      return
    }

    for (const { id, title, date, category } of this.reports.list()) {
      if (performance.now() >= deadline) {
        return
      }

      const module =
        category === 'daily' || isKnowledgeEntryCategory(category)
          ? category
          : 'profile'

      if (
        allowed &&
        !allowed.has(module) &&
        (module !== 'profile' || !allowed.has('profile:' + category))
      ) {
        continue
      }

      const text = await readKnowledgeText(this.reports.bodyPath(id))

      if (text === undefined) {
        continue
      }

      yield {
        id,
        title,
        date,
        kind: 'document' as const,
        category: knowledgeDocumentTitle(category),
        text,
      }
    }
  }

  /** Search registered text and notes, stopping once the requested page fills.
   * @param input Query and continuation offset from the previous page.
   */
  async search(input: Record<string, unknown>) {
    const query = knowledgeTextField(input.query, 160).toLowerCase()
    const offset = Number(input.offset ?? 0)

    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new Error('检索位置无效')
    }
    const items = [
      ...this.sources
        .list()
        .map((item) => ({ ...item, kind: 'source' as const })),
      ...this.reports.list().map((item) => ({
        ...item,
        kind: 'document' as const,
      })),
    ].sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
    const entries = []

    for (let index = offset; index < items.length; index++) {
      const item = items[index]
      let matches = knowledgeMetadataMatches(item, query)

      if (!matches && (item.kind === 'document' || item.bytes)) {
        const file =
          item.kind === 'source'
            ? this.sources.bodyPath(item)
            : this.reports.bodyPath(item.id)

        const text = await readKnowledgeText(file)

        if (text === undefined) {
          continue
        }

        matches = text.toLowerCase().includes(query)
      }

      if (matches) {
        const { id, title, date, kind } = item

        entries.push({ id, title, date, kind })

        if (entries.length === 40 && index + 1 < items.length) {
          return { entries, next: index + 1 }
        }
      }
    }

    return { entries, next: null }
  }
}
