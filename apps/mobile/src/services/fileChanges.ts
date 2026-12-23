import type { RemoteFileChange, RemoteTurn } from '../types/protocol'

export interface FileChangeSummary {
  path: string
  name: string
  diff: string
  added: number | null
  removed: number | null
}

/** 读取统一 diff 的 hunk 长度，用于区分正文与下一文件的文件头。
 * @param line 当前 diff 行。
 */
function hunkSize(line: string) {
  const match = new RegExp('^@@ -\\d+(?:,(\\d+))? \\+\\d+(?:,(\\d+))? @@').exec(line)

  return match
    ? { before: Number(match[1] ?? 1), after: Number(match[2] ?? 1) }
    : null
}

/** 解码 Git 的引号及 UTF-8 八进制路径，显示文件原名。
 * @param header diff 文件头中的路径。
 */
function decodePath(header: string) {
  const value = header.split('\t')[0].trim()

  if (!value.startsWith('"') || !value.endsWith('"')) {
    return value
  }

  return value
    .slice(1, -1)
    .replace(new RegExp('\\\\([\\\\"tnr])', 'g'), (_match, character: string) => {
      return (
        ({ t: '\t', n: '\n', r: '\r' } as Record<string, string>)[character] ??
        character
      )
    })
    .replace(new RegExp('(?:\\\\[0-7]{3})+', 'g'), (bytes) => {
      try {
        return decodeURIComponent(
          bytes.replace(
            new RegExp('\\\\([0-7]{3})', 'g'),
            (_match, value: string) =>
              '%' + parseInt(value, 8).toString(16).padStart(2, '0'),
          ),
        )
      } catch {
        return bytes
      }
    })
}

/** 统计真实 hunk 的文本增删，文件头不计数，二进制及缺失数据不伪造零行。
 * @param diff CLI 的统一 diff 文本。
 */
export function diffLineCounts(diff: string) {
  if (!diff.trim() || new RegExp('^(?:Binary files |GIT binary patch)', 'm').test(diff)) {
    return { added: null, removed: null }
  }
  let before = 0
  let after = 0
  let added = 0
  let removed = 0

  for (const line of diff.split(new RegExp('\\r?\\n'))) {
    const hunk = hunkSize(line)

    if (hunk) {
      before = hunk.before

      after = hunk.after
    } else if (after > 0 && line.startsWith('+')) {
      added++

      after--
    } else if (before > 0 && line.startsWith('-')) {
      removed++

      before--
    } else if (line.startsWith(' ')) {
      before = Math.max(0, before - 1)

      after = Math.max(0, after - 1)
    }
  }

  return before > 0 || after > 0
    ? { added: null, removed: null }
    : { added, removed }
}

/** 根据明确路径整理单个文件，保留完整 diff 供详情预览。
 * @param path CLI 报告的变更后路径。
 * @param diff 该文件的统一 diff。
 */
function summary(path: string, diff: string): FileChangeSummary {
  return {
    path,
    name: path.split(new RegExp('[\\\\/]')).pop() || path,
    diff,
    ...diffLineCounts(diff),
  }
}

/** 解析本轮聚合 diff，兼容 Git 文件头、增删、重命名和带空格路径。
 * @param diff CLI 推送的本轮统一 diff。
 */
export function parseFileChanges(diff: string): FileChangeSummary[] {
  const source = diff.split(new RegExp('\\r?\\n'))
  const sections: string[][] = []
  let current: string[] = []
  let before = 0
  let after = 0

  for (let index = 0; index < source.length; index++) {
    const line = source[index]
    const legacyHeader =
      before === 0 &&
      after === 0 &&
      line.trim() &&
      !new RegExp('^[\\s+@-]').test(line) &&
      source[index + 1]?.startsWith('@@ ')

    if (
      line.startsWith('diff --git ') ||
      legacyHeader ||
      (before === 0 &&
        after === 0 &&
        line.startsWith('--- ') &&
        source[index + 1]?.startsWith('+++ '))
    ) {
      if (
        current.length &&
        (current.some(
          (entry) => entry.startsWith('+++ ') || entry.startsWith('@@ '),
        ) ||
          line.startsWith('diff --git '))
      ) {
        sections.push(current)

        current = []
      }

      before = 0

      after = 0
    }

    current.push(line)
    const hunk = hunkSize(line)

    if (hunk) {
      before = hunk.before

      after = hunk.after
    } else if (after > 0 && line.startsWith('+')) {
      after--
    } else if (before > 0 && line.startsWith('-')) {
      before--
    } else if (line.startsWith(' ')) {
      before = Math.max(0, before - 1)

      after = Math.max(0, after - 1)
    }
  }

  if (current.length) {
    sections.push(current)
  }
  const result: FileChangeSummary[] = []

  for (const lines of sections) {
    const fileHeader = lines.find((line) => line.startsWith('diff --git '))
    const before = lines.find((line) => line.startsWith('--- '))?.slice(4)
    const after = lines.find((line) => line.startsWith('+++ '))?.slice(4)
    const rename = lines
      .find((line) => line.startsWith('rename to '))
      ?.slice(10)
    const legacyPath = lines.find(
      (line, index) =>
        line.trim() &&
        !new RegExp('^[\\s+@-]').test(line) &&
        lines[index + 1]?.startsWith('@@ '),
    )
    const fallback =
      fileHeader &&
      new RegExp('^diff --git (?:"(?:\\\\.|[^"])*"|a\\/.*?) ("(?:\\\\.|[^"])*"|b\\/.*)$').exec(
        fileHeader,
      )?.[1]
    const candidate =
      after && after !== '/dev/null' ? after : before || fallback
    const path = rename
      ? decodePath(rename)
      : candidate
        ? decodePath(candidate).replace(new RegExp('^[ab]\\/'), '')
        : legacyPath || ''

    if (path && path !== '/dev/null') {
      result.push(summary(path, lines.join('\n').trim()))
    }
  }

  return result
}

/** 优先使用 CLI 的本轮聚合快照；历史或旧快照缺失时合并结构化文件项。
 * @param turn 当前展示的最后一轮任务。
 * @param diff 当前轮次最近一次聚合 diff。
 */
export function turnFileChanges(
  turn: RemoteTurn | undefined,
  diff: string,
): FileChangeSummary[] {
  const snapshot = parseFileChanges(diff)

  if (snapshot.length) {
    return snapshot
  }
  const files = new Map<string, FileChangeSummary>()

  for (const item of turn?.items || []) {
    if (
      item.type !== 'fileChange' ||
      ['failed', 'declined', 'inProgress'].includes(item.status || '')
    ) {
      continue
    }
    const changes: RemoteFileChange[] =
      item.changes ||
      parseFileChanges(item.text).map((file) => ({
        path: file.path,
        diff: file.diff,
      }))

    for (const change of changes) {
      const path = change.movePath || change.path
      const next = summary(path, change.diff)
      const previous = files.get(path)

      if (previous) {
        next.diff = previous.diff + '\n' + next.diff

        next.added =
          previous.added === null || next.added === null
            ? null
            : previous.added + next.added

        next.removed =
          previous.removed === null || next.removed === null
            ? null
            : previous.removed + next.removed
      }

      files.set(path, next)
    }
  }

  return [...files.values()]
}
