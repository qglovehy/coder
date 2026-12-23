import type { RemoteAttachment, RemoteWebPage } from './remote'

export type ResourceKind =
  'image' | 'document' | 'html' | 'markdown' | 'text' | 'file'

export type ChatFileResult =
  | { kind: 'text'; page: RemoteWebPage; canReveal: boolean }
  | { kind: 'image'; file: RemoteAttachment; canReveal: boolean }
  | { kind: 'folder' }

export type ArticleFilePreview =
  | Exclude<ChatFileResult, { kind: 'folder' }>
  | { kind: 'original'; file: RemoteAttachment; canReveal: boolean }

const mimeTypes: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  html: 'text/html',
  htm: 'text/html',
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
}

const textExtensions = new Set(
  'txt csv tsv json jsonl log yaml yml xml ini toml conf properties css scss js jsx mjs cjs ts tsx vue py java kt go rs rb php sh ps1 bat cmd sql c cpp h hpp cs swift gradle pom'.split(
    ' ',
  ),
)

/** 按可信 MIME 和扩展名选择预览方式，未知文件保留原文件交给系统。
 * @param name 文件名或链接的路径部分。
 * @param mime 电脑或下载响应返回的内容类型。
 */
export function resourceType(name: string, mime = '') {
  return resourceFileType(name.split(new RegExp('[?#]'))[0], mime)
}

/** 分类真实文件名，保留文件名中的井号和问号。
 * @param name 文件系统提供的文件名。
 * @param mime 可信的内容类型。
 */
export function resourceFileType(name: string, mime = '') {
  const match = new RegExp('\\.([a-z0-9]+)$', 'i').exec(name)
  const extension = match ? match[1].toLowerCase() : ''
  const type =
    mime.split(';')[0].trim().toLowerCase() ||
    mimeTypes[extension] ||
    'application/octet-stream'
  let kind: ResourceKind = 'file'

  if (new RegExp('^image\\/(png|jpeg|webp|gif)$').test(type)) {
    kind = 'image'
  } else if (type === 'text/html') {
    kind = 'html'
  } else if (type === 'text/markdown' || extension === 'md') {
    kind = 'markdown'
  } else if (
    type.startsWith('text/') ||
    textExtensions.has(extension) ||
    new RegExp('^(?:Dockerfile|Makefile|README|LICENSE|CHANGELOG)$', 'i').test(
      name,
    )
  ) {
    kind = 'text'
  } else if (
    ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'].includes(extension) ||
    new RegExp('(?:pdf|msword|ms-excel|ms-powerpoint|officedocument)').test(
      type,
    )
  ) {
    kind = 'document'
  }

  return { kind, extension, mime: type }
}
