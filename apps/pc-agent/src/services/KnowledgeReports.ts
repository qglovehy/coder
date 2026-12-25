import { attachmentLimits } from '@coder/protocol/attachments'
import {
  removeArticleAttachments,
  storeArticleAttachments,
} from './KnowledgeArticleAttachments'
import type { StoredAttachment } from './AttachmentStore'
import {
  inlineUploads,
  noteImages,
  keepBackgroundImages,
  type KnowledgeNoteImages,
} from './KnowledgeNoteImages'
import { lstatSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  isKnowledgeEntryCategory,
  knowledgeAnalysisNotes,
  knowledgeCategories,
  type KnowledgeCitation,
  type KnowledgeDocument,
  type KnowledgeNoteImage,
} from '@coder/protocol/personalKnowledge'
import {
  type KnowledgeStorage,
  cleanKnowledgeWriteFile,
  knowledgeFileNames,
  knowledgeTextField,
  readKnowledgeJson,
} from './KnowledgeStorage'

type DocumentCategory = KnowledgeDocument['category']

export type KnowledgeReport = {
  citations?: KnowledgeCitation[]
  date: string
  categories: DocumentCategory[]
  images?: Partial<Record<DocumentCategory, KnowledgeNoteImage[]>>
  formattedMarkdown?: Partial<Record<DocumentCategory, string>>
  sections?: Partial<Record<DocumentCategory, string>>
  titles?: Partial<Record<DocumentCategory, string>>
}
const reportPattern = new RegExp(
  '^(?:[0-9a-f-]{36}|daily-\\d{4}-\\d{2}-\\d{2})$',
)

/** Return the default label for a published report category.
 * @param category Stored report section category.
 */
export function knowledgeDocumentTitle(category: DocumentCategory) {
  return category === 'daily' ? '每日总结' : knowledgeCategories[category]
}

/** Store and retrieve published notes, profile sections and daily reports. */
export class KnowledgeReports {
  /** Use the private library for report paths and publication.
   * @param storage Private library storage.
   */
  constructor(private storage: KnowledgeStorage) {}

  /** Resolve the Markdown body of a document already verified by the report index.
   * @param id Report and category identifier returned by list.
   */
  bodyPath(id: string) {
    return join(this.storage.folder('reports'), id + '.md')
  }

  /** 列出已发布的文档。
   * @param analysis 是否统计用户笔记大小，自动生成的画像章节没有自定义标题。
   */
  list(analysis = false) {
    const directory = this.storage.folder('reports')

    return knowledgeFileNames(directory, reportPattern, true)
      .flatMap((id) => {
        const folder = join(directory, id)
        const report = readKnowledgeJson<KnowledgeReport>(
          join(folder, 'report.json'),
        )

        if (!report) {
          return []
        }
        const files = new Set(knowledgeFileNames(folder, new RegExp('\\.md$')))

        return report.categories
          .filter((category) => files.has(category + '.md'))
          .map((category): KnowledgeDocument => ({
            id: id + '/' + category,
            ...(analysis &&
              isKnowledgeEntryCategory(category) &&
              report.titles?.[category] && {
                analysisBytes: lstatSync(join(folder, category + '.md'), {
                  throwIfNoEntry: false,
                })?.size,
              }),
            title:
              report.titles?.[category] || knowledgeDocumentTitle(category),
            category,
            ...(report.sections?.[category] && {
              section: report.sections[category],
            }),
            date: report.date,
          }))
      })
      .sort((left, right) => right.date.localeCompare(left.date))
  }

  /** 只用已登记笔记的文档标识匹配分析请求。 */
  analysisNotes() {
    return new Map(
      knowledgeAnalysisNotes(this.list(true)).map((note) => [note.id, note]),
    )
  }

  /** 分批读取已入选笔记的原文，不读取图片或 AI 排版副本。
   * @param id 由笔记索引验证过的文档 ID。
   * @param bytes 选中时的原文大小。
   */
  analysisText(id: string, bytes: number) {
    const path = this.bodyPath(id)
    const file = lstatSync(path, { throwIfNoEntry: false })

    if (!file?.isFile() || file.size !== bytes) {
      throw new Error('笔记已变更，请刷新后重新分析')
    }

    return readFileSync(path, 'utf8')
      .replace(new RegExp('^# [^\\r\\n]*\\r?\\n\\r?\\n'), '')
      .trim()
  }

  /** Publish all report sections together by renaming a complete report directory.
   * @param id Generated run identifier.
   * @param date Report timestamp.
   * @param entries Markdown content and optional display title by category.
   * @param files Images to store alongside a newly created note.
   * @param formattedMarkdown Optional AI preview text for the first entry.
   * @param originals Original files requested for a single new note.
   */
  publish(
    id: string,
    date: string,
    entries: [DocumentCategory, string, string?, string?][],
    files?: KnowledgeNoteImages,
    formattedMarkdown?: string,
    originals?: readonly StoredAttachment[],
  ) {
    const directory = this.storage.folder('reports', true)
    const destination = join(directory, id)

    if (lstatSync(destination, { throwIfNoEntry: false })?.isDirectory()) {
      return
    }

    this.storage.publishDirectory(destination, (staging) => {
      const images = noteImages(files)

      for (const [category, markdown] of entries) {
        writeFileSync(
          join(staging, category + '.md'),
          inlineUploads(markdown, images),
          {
            mode: 0o600,
          },
        )
      }

      images.forEach(({ id }, index) => {
        writeFileSync(join(staging, id), files!.images[index].bytes, {
          mode: 0o600,
        })
      })

      if (originals?.length) {
        storeArticleAttachments(staging, originals)
      }

      this.storage.save(staging, 'report.json', {
        images: images.length ? { [entries[0][0]]: images } : undefined,
        formattedMarkdown: formattedMarkdown
          ? { [entries[0][0]]: formattedMarkdown }
          : undefined,
        date,
        categories: entries.map(([category]) => category),
        sections: Object.fromEntries(
          entries.map(([category, , , section]) => [category, section]),
        ),
        titles: Object.fromEntries(
          entries.map(([category, , title]) => [category, title]),
        ),
      })
    })
  }

  /** Update a registered note while preserving its report siblings and citations.
   * @param id Registered note identifier.
   * @param title New list title.
   * @param markdown Complete document with its heading.
   * @param section Optional custom group.
   * @param retained Stored image identifiers retained after editing.
   * @param files New images to add to the note.
   * @param formattedMarkdown Optional AI preview text replacing the previous version.
   * @param known Images known to the editor when it prepared the change.
   */
  edit(
    id: unknown,
    title: string,
    markdown: string,
    section: string | undefined,
    retained: unknown,
    files?: KnowledgeNoteImages,
    formattedMarkdown?: string,
    known?: unknown,
  ) {
    const previous = this.read(id)
    const { category } = previous

    if (!isKnowledgeEntryCategory(category)) {
      throw new Error('只能编辑笔记条目')
    }
    const directory = join(
      this.storage.folder('reports'),
      previous.id.split('/')[0],
    )
    const report = readKnowledgeJson<KnowledgeReport>(
      join(directory, 'report.json'),
    )

    if (!report) {
      throw new Error('知识条目不存在')
    }
    const existing = previous.images
    const preserved = keepBackgroundImages(markdown, existing, retained, known)

    retained = preserved.retained

    if (
      retained !== undefined &&
      (!Array.isArray(retained) ||
        retained.some((id) => !existing.some((entry) => entry.id === id)))
    ) {
      throw new Error('笔记图片已变更，请重新打开')
    }
    const keep = existing.filter(
      ({ id }) => retained === undefined || retained.includes(id),
    )
    const added = noteImages(files)
    const images = [...keep, ...added]

    if (
      images.length > attachmentLimits.count ||
      images.reduce((sum, item) => sum + item.size, 0) >
        attachmentLimits.totalBytes
    ) {
      throw new Error('每条笔记最多 8 张图片，总计不超过 50 MB')
    }

    let bodyReplaced = false

    try {
      added.forEach(({ id }, index) => {
        writeFileSync(join(directory, id), files!.images[index].bytes, {
          mode: 0o600,
        })
      })

      this.storage.write(
        directory,
        category + '.md',
        inlineUploads(preserved.markdown, added),
      )

      bodyReplaced = true

      this.storage.save(directory, 'report.json', {
        ...report,
        images: { ...report.images, [category]: images },
        formattedMarkdown: {
          ...report.formattedMarkdown,
          [category]: formattedMarkdown,
        },
        titles: { ...report.titles, [category]: title },
        sections: { ...report.sections, [category]: section },
      })
    } catch (error) {
      if (bodyReplaced) {
        try {
          this.storage.write(directory, category + '.md', previous.markdown)
        } catch (rollbackError) {
          throw new Error(
            '条目保存失败，正文未能恢复，请保留当前编辑内容并重试保存',
            {
              cause: new AggregateError([error, rollbackError]),
            },
          )
        }
      }

      for (const image of added) {
        cleanKnowledgeWriteFile(join(directory, image.id))
      }
      throw error
    }

    for (const image of existing.filter((entry) => !keep.includes(entry))) {
      cleanKnowledgeWriteFile(join(directory, image.id))
    }

    return { id: previous.id }
  }

  /** Rename a custom group across its notes while preserving their other metadata.
   * @param current Current group name.
   * @param value Replacement group name.
   */
  renameSection(current: unknown, value: unknown) {
    const from = knowledgeTextField(current, 100)
    const name = knowledgeTextField(value, 100).replace(
      new RegExp('\\s+', 'g'),
      ' ',
    )
    const notes = this.list().filter(({ category }) =>
      isKnowledgeEntryCategory(category),
    )
    const matching = notes.filter(({ section }) => section === from)

    if (!matching.length) {
      throw new Error('分组已变更，请刷新后重试')
    }

    if (from === name) {
      return { name }
    }

    if (notes.some(({ section }) => section === name)) {
      throw new Error('已有同名分组')
    }
    const root = this.storage.folder('reports')
    const changes = new Map<
      string,
      {
        before: KnowledgeReport
        sections: NonNullable<KnowledgeReport['sections']>
      }
    >()

    for (const { id, category } of matching) {
      const folder = join(root, id.split('/')[0])
      let change = changes.get(folder)

      if (!change) {
        const before = readKnowledgeJson<KnowledgeReport>(
          join(folder, 'report.json'),
        )

        if (!before) {
          throw new Error('分组已变更，请刷新后重试')
        }

        change = { before, sections: { ...before.sections } }

        changes.set(folder, change)
      }

      change.sections[category] = name
    }
    const written: [string, KnowledgeReport][] = []

    try {
      for (const [folder, { before, sections }] of changes) {
        this.storage.save(folder, 'report.json', { ...before, sections })

        written.push([folder, before])
      }
    } catch (cause) {
      for (const [folder, before] of written) {
        this.storage.save(folder, 'report.json', before)
      }

      throw cause
    }

    return { name }
  }

  /** Read one published Markdown file by its registered document identifier.
   * @param id Report and category identifier.
   */
  read(id: unknown) {
    const match = this.list().find((entry) => entry.id === id)

    if (!match) {
      throw new Error('知识条目不存在')
    }

    const [report] = match.id.split('/')

    const metadata = readKnowledgeJson<KnowledgeReport>(
      join(this.storage.folder('reports'), report, 'report.json'),
    )

    return {
      ...match,
      citations: metadata?.citations,
      images: metadata?.images?.[match.category] ?? [],
      ...(metadata?.formattedMarkdown?.[match.category] && {
        formattedMarkdown: metadata.formattedMarkdown[match.category],
      }),
      markdown: readFileSync(this.bodyPath(match.id), 'utf8'),
    }
  }

  /** Read one image registered to the selected note.
   * @param id Note identifier.
   * @param imageId Opaque image identifier.
   */
  image(id: unknown, imageId: unknown) {
    const note = this.read(id)
    const image = note.images.find((entry) => entry.id === imageId)

    if (!image || !new RegExp('^[a-f0-9-]{36}$').test(image.id)) {
      throw new Error('笔记图片不存在')
    }
    const path = join(
      this.storage.folder('reports'),
      note.id.split('/')[0],
      image.id,
    )

    if (!lstatSync(path).isFile()) {
      throw new Error('笔记图片不可用')
    }

    return { data: readFileSync(path).toString('base64') }
  }

  /** Delete a registered entry while retaining the other sections of its report.
   * @param id Report and category identifier.
   */
  delete(id: unknown) {
    if (typeof id !== 'string') {
      throw new Error('知识条目标识无效')
    }
    const [reportId, category, extra] = id.split('/')

    if (
      extra !== undefined ||
      !reportPattern.test(reportId) ||
      !isKnowledgeEntryCategory(category)
    ) {
      throw new Error('知识条目标识无效')
    }
    const directory = join(this.storage.folder('reports'), reportId)
    const folder = lstatSync(directory, { throwIfNoEntry: false })

    if (!folder) {
      return { id }
    }

    if (!folder.isDirectory()) {
      throw new Error('知识条目目录不可用')
    }
    const report = readKnowledgeJson<KnowledgeReport>(
      join(directory, 'report.json'),
    )

    if (!report) {
      throw new Error('知识条目不存在')
    }

    if (!report.categories.includes(category)) {
      return { id }
    }
    const file = join(directory, category + '.md')
    const markdown = lstatSync(file, { throwIfNoEntry: false })

    if (markdown && !markdown.isFile()) {
      throw new Error('知识条目文件不可用')
    }

    for (const image of report.images?.[category] ?? []) {
      rmSync(join(directory, image.id), { force: true })
    }

    rmSync(file, { force: true })

    delete report.titles?.[category]

    delete report.sections?.[category]

    delete report.images?.[category]

    delete report.formattedMarkdown?.[category]

    report.categories = report.categories.filter((item) => item !== category)

    this.storage.save(directory, 'report.json', report)

    if (!report.categories.length) {
      removeArticleAttachments(directory)
    }

    return { id }
  }
}
