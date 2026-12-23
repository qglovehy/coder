import { lstatSync, mkdirSync } from 'node:fs'
import { dirname, extname, join, relative, sep } from 'node:path'
import {
  knowledgeSourceCategoryLabel,
  knowledgeSourceTypes,
  type KnowledgeSource,
} from '@coder/protocol/personalKnowledge'
import { knowledgeFileNames, type KnowledgeStorage } from './KnowledgeStorage'

const sourceName = new RegExp('(?:^| · )([0-9a-f]{64})$')
export const knowledgeSourceIdPattern = new RegExp('^[0-9a-f]{64}$')
const labels = [
  ...new Set(
    Object.keys(knowledgeSourceTypes).map((type) =>
      knowledgeSourceCategoryLabel(type as KnowledgeSource['type']),
    ),
  ),
  '项目',
]
const documentGroups = ['Word', 'Excel', 'PPT', 'PDF', '其他文件']

/** Build a display name safe to use on Windows, macOS and Linux.
 * @param value User-visible title or filename stem.
 * @param limit Maximum number of Unicode characters.
 */
export function knowledgeDisplayName(value: string, limit: number) {
  const safe = value
    .normalize('NFC')
    .replace(new RegExp('[<>:"/\\\\|?*\\p{Cc}]', 'gu'), '_')

  return (
    Array.from(safe.trim())
      .slice(0, limit)
      .join('')
      .replace(new RegExp('[. ]+$'), '') || '资料'
  )
}

/** Assign a physical category using the saved source type and the original extension.
 * @param source Registered source metadata.
 */
export function knowledgeSourceGroups(
  source: Pick<KnowledgeSource, 'type' | 'folder' | 'file'>,
) {
  if (source.folder) {
    return ['项目']
  }
  const category = knowledgeSourceCategoryLabel(source.type)

  if (source.type !== 'document' || !source.file) {
    return [category]
  }
  const extension = extname(source.file.name).toLowerCase()
  const group = new RegExp('^(?:\\.doc[xm]?|\\.rtf|\\.odt)$').test(extension)
    ? 'Word'
    : new RegExp('^(?:\\.xls[xmb]?|\\.csv|\\.tsv|\\.ods)$').test(extension)
      ? 'Excel'
      : new RegExp('^(?:\\.ppt[xm]?|\\.pps[xm]?|\\.odp)$').test(extension)
        ? 'PPT'
        : extension === '.pdf'
          ? 'PDF'
          : '其他文件'

  return [category, group]
}

/** Locate both legacy hash directories and readable, categorized source directories. */
export class KnowledgeSourcePaths {
  private known = new Map<string, string>()

  /** Resolve all source directories inside the active library.
   * @param storage Private library storage.
   */
  constructor(private storage: KnowledgeStorage) {}

  /** Enumerate managed source names without traversing attached project folders. */
  list() {
    const root = this.storage.folder('sources')
    const paths = new Map<string, string>()
    const documents = knowledgeSourceCategoryLabel('document')

    for (const name of knowledgeFileNames(
      root,
      knowledgeSourceIdPattern,
      true,
    )) {
      paths.set(name, join(root, name))
    }

    for (const category of labels) {
      const parent = join(root, category)

      if (!lstatSync(parent, { throwIfNoEntry: false })?.isDirectory()) {
        continue
      }
      const directories =
        category === documents
          ? [parent, ...documentGroups.map((group) => join(parent, group))]
          : [parent]

      for (const directory of directories) {
        if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
          continue
        }

        for (const name of knowledgeFileNames(directory, sourceName, true)) {
          const id = sourceName.exec(name)![1]

          if (!paths.has(id)) {
            paths.set(id, join(directory, name))
          }
        }
      }
    }

    this.known = paths

    return paths
  }

  /** Get one registered directory, reloading on a cache miss or a manual move.
   * @param id Validated immutable source identifier.
   * @param discover Whether older or concurrently added sources may require scanning.
   */
  find(id: string, discover = true) {
    const root = this.storage.folder('sources')
    const cached = this.known.get(id)

    if (cached) {
      let directory = root
      let valid = true

      for (const part of relative(root, cached).split(sep)) {
        directory = join(directory, part)

        if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
          valid = false

          break
        }
      }

      if (valid) {
        return cached
      }

      this.known.delete(id)
    }
    const legacy = join(root, id)

    if (lstatSync(legacy, { throwIfNoEntry: false })?.isDirectory()) {
      return legacy
    }

    return discover ? this.list().get(id) : undefined
  }

  /** Prepare a categorized parent for atomic source publication.
   * @param source Validated source metadata.
   */
  destination(source: KnowledgeSource) {
    let directory = this.storage.folder('sources', true)

    for (const group of knowledgeSourceGroups(source)) {
      directory = join(directory, group)

      if (!lstatSync(directory, { throwIfNoEntry: false })) {
        mkdirSync(directory, { recursive: true, mode: 0o700 })
      }

      if (!lstatSync(directory).isDirectory()) {
        throw new Error('资料分类目录不可用')
      }
    }

    return join(
      directory,
      source.date +
        ' ' +
        knowledgeDisplayName(source.title, 36) +
        ' · ' +
        source.id,
    )
  }

  /** Remember the path of a newly published source.
   * @param id Published source identifier.
   * @param directory Classified source directory.
   */
  remember(id: string, directory: string) {
    this.known.set(id, directory)
  }

  /** Determine whether a source uses readable filenames for its original.
   * @param directory Resolved source directory.
   */
  classified(directory: string) {
    return dirname(directory) !== this.storage.folder('sources')
  }
}
