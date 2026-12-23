import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, normalize, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import MarkdownIt from 'markdown-it'
import type { RemoteTurn } from '@coder/protocol/remote'
import { attachmentLimits } from '@coder/protocol/attachments'
import {
  resourceFileType,
  type ChatFileResult,
} from '@coder/protocol/resources'
import { resourceTextPreview, type AttachmentStore } from './AttachmentStore'
import { launchWindowsDesktop } from './DesktopLauncher'

const run = promisify(execFile)
const textBytes = 1024 * 1024
const markdown = new MarkdownIt({ html: false })
const validateLink = markdown.validateLink

markdown.validateLink = (url) =>
  new RegExp('^file:\\/\\/', 'i').test(url) || validateLink(url)

/** 把聊天链接解析为当前电脑上的普通路径。
 * @param cwd 用于解析相对路径的已登记项目目录。
 * @param target 用户点击的相对路径、绝对路径或文件 URL。
 */
function localPath(cwd: string | undefined, target: unknown) {
  if (typeof target !== 'string' || !target.trim() || target.length > 2048) {
    throw new Error('文件路径无效')
  }
  let path: string

  try {
    path = new RegExp('^file:\\/\\/', 'i').test(target)
      ? fileURLToPath(target)
      : target.replace(new RegExp('^\\/([a-z]:[\\\\/])', 'i'), '$1')
  } catch {
    throw new Error('文件链接无效')
  }

  if (
    path.includes('\0') ||
    new RegExp('^[\\\\/]{2}').test(path) ||
    (process.platform === 'win32' &&
      new RegExp('[:*?"<>|]').test(
        path.replace(new RegExp('^[a-z]:[\\\\/]', 'i'), ''),
      )) ||
    (new RegExp('^[a-z][a-z0-9+.-]*:', 'i').test(path) &&
      !new RegExp('^[a-z]:[\\\\/]', 'i').test(path)) ||
    (process.platform !== 'win32' &&
      new RegExp('^[a-z]:[\\\\/]', 'i').test(path))
  ) {
    throw new Error('此链接指向当前电脑无法打开的位置')
  }

  if (cwd) {
    return resolve(cwd, path)
  }
  const absolute =
    process.platform === 'win32'
      ? new RegExp('^[a-z]:[\\\\/]', 'i').test(path)
      : isAbsolute(path)

  if (!absolute) {
    throw new Error('请使用完整的本地文件路径')
  }

  return normalize(path)
}

/** 只认可电脑保存的助手答复中的真实链接，排除用户输入、代码示例和图片。
 * @param turns 当前连接已打开的同项目会话记录。
 * @param cwd 项目目录，用于解析相对链接。
 * @param source 请求文件的真实路径。
 */
function linkedInReply(turns: RemoteTurn[], cwd: string, source: string) {
  /** 对照客户端解码和去行号后的完整目标路径。
   * @param href 助手答复中的链接地址。
   */
  function matches(href: string) {
    try {
      const path = new RegExp('^file:\\/\\/', 'i').test(href)
        ? href
        : decodeURIComponent(href)

      return (
        localPath(cwd, path.replace(new RegExp(':\\d+(?::\\d+)?$'), '')) ===
        source
      )
    } catch {
      return false
    }
  }

  return turns.some((turn) =>
    turn.items.some((item) => {
      if (item.type !== 'agentMessage') {
        return false
      }

      if (
        item.presentation?.sections.some(({ blocks }) =>
          blocks.some(
            (block) =>
              (block.type === 'link' && matches(block.url)) ||
              (block.type === 'resources' &&
                block.items.some(({ url }) => url && matches(url))),
          ),
        )
      ) {
        return true
      }

      return (
        new RegExp('\\.(?:md|markdown)\\b', 'i').test(item.text) &&
        markdown
          .parse(item.text, {})
          .some(({ children }) =>
            children?.some(
              (token) =>
                token.type === 'link_open' &&
                matches(token.attrGet('href') || ''),
            ),
          )
      )
    }),
  )
}

/** 有界读取文本，避免预览期间文件持续增长或变为特殊文件。
 * @param path 已校验的真实文件路径。
 */
async function readText(path: string) {
  const flags =
    process.platform === 'win32'
      ? constants.O_RDONLY
      : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const file = await open(path, flags)

  try {
    const before = await file.stat()

    if (!before.isFile() || before.size > textBytes) {
      throw new Error('文本不可预览或超过 1 MB')
    }
    const bytes = Buffer.alloc(before.size)
    let offset = 0

    while (offset < bytes.length) {
      const { bytesRead } = await file.read(
        bytes,
        offset,
        bytes.length - offset,
      )

      if (!bytesRead) {
        throw new Error('文件内容已变化，请重试')
      }

      offset += bytesRead
    }
    const after = await file.stat()

    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      throw new Error('文件内容已变化，请重试')
    }

    return bytes
  } finally {
    await file.close()
  }
}

/** 在文件管理器中选中文件，目录则直接打开。
 * @param path 已验证的文件或目录绝对路径。
 * @param selectFile 是否选中文件。
 */
export async function openChatFolder(path: string, selectFile: boolean) {
  if (process.platform === 'win32') {
    try {
      await launchWindowsDesktop(
        selectFile ? 'chatFileSelect' : 'chatFileFolder',
        path,
      )
    } catch (cause) {
      throw new Error(
        selectFile
          ? 'Windows 文件管理器未确认选中文件，请在电脑端重试'
          : '无法打开电脑上的文件目录',
        { cause },
      )
    }
  } else if (process.platform === 'darwin') {
    const args = selectFile ? ['-R', path] : ['-a', 'Finder', path]

    await run('/usr/bin/open', args, { timeout: 10_000 })
  } else {
    throw new Error('此电脑暂不支持打开目录，可复制路径查看')
  }
}

/** 预览项目文件和助手答复链接的 Markdown，其余链接只打开电脑上的目录。
 * @param attachments 已登记项目的附件存储。
 * @param projectId 已验证的项目标识，无项目时为空字符串。
 * @param cwd 项目工作目录，无项目时只定位绝对路径。
 * @param target 聊天文件链接。
 * @param reveal 是否直接打开目录。
 * @param openFolder 在电脑桌面选中文件或打开目录。
 * @param turns 当前连接已打开的同项目会话记录。
 */
export async function openChatFile(
  attachments: AttachmentStore,
  projectId: string,
  cwd: string | undefined,
  target: unknown,
  reveal: boolean,
  openFolder = openChatFolder,
  turns: RemoteTurn[] = [],
): Promise<ChatFileResult> {
  const requested = localPath(cwd, target)
  const source = await realpath(requested).catch(() => '')

  if (!source || new RegExp('^[\\\\/]{2}').test(source)) {
    throw new Error('文件或目录不可访问，请检查路径是否已变化')
  }
  const info = await stat(source)

  if (!info.isFile() && !info.isDirectory()) {
    throw new Error('此链接不是普通文件或目录')
  }

  if (!reveal && cwd && info.isFile()) {
    const canReveal =
      process.platform === 'win32' || process.platform === 'darwin'
    const root = await realpath(cwd)
    const within = relative(root, source)
    const inProject =
      within &&
      !isAbsolute(within) &&
      within !== '..' &&
      !within.startsWith('..' + sep)
    const name = basename(source)
    const { kind, mime } = resourceFileType(name)
    const preview =
      inProject ||
      (kind === 'markdown' &&
        requested === source &&
        linkedInReply(turns, cwd, source))

    try {
      if (
        inProject &&
        kind === 'image' &&
        info.size <= attachmentLimits.fileBytes
      ) {
        return {
          kind: 'image',
          file: attachments.snapshot(projectId, root, source, true),
          canReveal,
        }
      }

      if (
        preview &&
        (kind === 'text' || kind === 'markdown' || kind === 'html')
      ) {
        return {
          kind: 'text',
          page: resourceTextPreview(
            projectId,
            name,
            mime,
            source,
            await readText(source),
          ),
          canReveal,
        }
      }
    } catch {
      // 损坏、编码不兼容或无法读取时，保留进入真实目录的路径。
    }
  }

  await openFolder(source, info.isFile())

  return { kind: 'folder' }
}
