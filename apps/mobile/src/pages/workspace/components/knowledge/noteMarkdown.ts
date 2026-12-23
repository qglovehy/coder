/** Convert legacy image metadata into editable references when the old body omitted them.
 * @param markdown Saved note body.
 * @param ids Registered image IDs.
 */
export function restoreNoteMarkdown(markdown: string, ids: string[]) {
  const references = new Set(noteImages(markdown).map(([, source]) => source))

  return [
    markdown.trim(),
    ...ids
      .filter((id) => !references.has('./' + id))
      .map((id) => `![截图](./${id})`),
  ]
    .filter(Boolean)
    .join('\n\n')
}

// Managed images may appear alone or alongside other content in a paragraph.
const noteImageReference = new RegExp(
  '!\\[截图\\]\\((\\.\\/[a-f0-9-]{36}|note-draft:[\\w-]+)( "(?:\\\\.|[^"\\\\\\r\\n])*")?\\)',
  'g',
)

/** 按匹配位置排除转义的截图，兼容不支持正则后顾断言的 App。
 * @param markdown 笔记正文。
 */
export function noteImages(markdown: string) {
  return [...markdown.matchAll(noteImageReference)].filter(
    (match) => markdown[match.index - 1] !== '\\',
  )
}

/** 上传后只更新未转义的图片。
 * @param markdown 笔记正文。
 * @param replace 根据原文、地址和标题生成新引用。
 */
export function replaceNoteImages(
  markdown: string,
  replace: (match: string, source: string, title: string) => string,
) {
  return markdown.replace(noteImageReference, (match, source, title, offset) =>
    markdown[offset - 1] === '\\' ? match : replace(match, source, title ?? ''),
  )
}
