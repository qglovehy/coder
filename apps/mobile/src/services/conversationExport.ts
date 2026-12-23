import type { RemoteConversation, RemoteAttachment } from '../types/protocol'
import { exportZip, exportUtf8 } from './exportArchive'

/** 为导出文件生成 Windows、macOS 和 Linux 通用文件名。
 * @param name 会话或附件的原始名称。
 */
export function exportName(name: string) {
  const normalized = [...name]
    .map((character) =>
      character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127
        ? '_'
        : character,
    )
    .join('')

  return (
    normalized
      .replace(new RegExp('[\\\\/:*?"<>|]', 'g'), '_')
      .replace(new RegExp('\\s+', 'g'), ' ')
      .trim()
      .replace(new RegExp('[ .]+$'), '')
      .slice(0, 100) || '会话'
  )
}

/** 转义 Markdown 附件标签，正文保持原有 Markdown 格式。
 * @param value 文件名或错误原因。
 */
function label(value: string) {
  return value
    .replace(new RegExp('\\s+', 'g'), ' ')
    .replace(new RegExp('[\\\\[\\]*_`]', 'g'), '\\$&')
}

/** 生成完整轮次内容，不裁剪正文、代码和文件变更。
 * @param thread 完整会话快照。
 * @param resources 已打包附件的相对路径或未包含原因。
 */
export function conversationMarkdown(
  thread: RemoteConversation,
  resources = new Map<string, { path?: string; reason?: string }>(),
) {
  const output = [
    '# ' + thread.name.replace(new RegExp('\\s+', 'g'), ' ').trim(),
    '',
  ]
  const titles: Record<string, string> = {
    userMessage: '提问',
    agentMessage: '回复',
    reasoning: '思考',
    plan: '计划',
    commandExecution: '命令执行',
    fileChange: '文件变更',
  }

  for (const turn of thread.turns) {
    for (const item of turn.items) {
      if (!item.text && !item.attachments?.length && !item.changes?.length) {
        continue
      }

      output.push('## ' + (titles[item.type] || item.type), '', item.text, '')

      for (const file of item.attachments || []) {
        const resource = resources.get(file.id)

        if (resource?.path) {
          output.push(
            (file.kind === 'image' ? '!' : '') +
              '[' +
              label(file.name) +
              '](' +
              resource.path.split('/').map(encodeURIComponent).join('/') +
              ')',
            '',
          )
        } else {
          output.push(
            '- 附件：' +
              label(file.name) +
              '（' +
              label(
                resource?.reason ||
                  file.unavailableReason ||
                  '未打包，使用“导出含附件”可包含原文件',
              ) +
              '）',
            '',
          )
        }
      }

      for (const change of item.changes || []) {
        let length = 3

        for (const match of change.diff.matchAll(new RegExp('`+', 'g'))) {
          length = Math.max(length, match[0].length + 1)
        }
        const fence = '`'.repeat(length)

        output.push(
          '### ' + change.path.replace(new RegExp('\\s+', 'g'), ' '),
          '',
          fence + 'diff',
          change.diff,
          fence,
          '',
        )
      }
    }

    if (turn.error) {
      output.push(
        '> 本轮错误：' + turn.error.replace(new RegExp('\\n', 'g'), '\n> '),
        '',
      )
    }
  }

  return output.join('\n')
}

/** 读取完整会话并按需打包可恢复附件，不切换当前会话。
 * @param target 侧栏选择的会话元数据。
 * @param attachments 是否导出 ZIP 及附件。
 * @param ports 历史、附件读取和连接有效性检查。
 */
export async function prepareConversationExport(
  target: RemoteConversation,
  attachments: boolean,
  ports: {
    read: () => Promise<RemoteConversation>
    file: (file: RemoteAttachment) => Promise<string>
    active: () => boolean
  },
) {
  const thread = await ports.read()

  if (
    !ports.active() ||
    thread.id !== target.id ||
    thread.projectId !== target.projectId
  ) {
    throw new Error('连接或会话已变化，请重新导出')
  }
  const resources = new Map<string, { path?: string; reason?: string }>()
  const files: { name: string; data: Uint8Array }[] = []
  let total = 0
  let missing = 0

  if (attachments) {
    const unique = new Map(
      thread.turns
        .flatMap((turn) => turn.items.flatMap((item) => item.attachments || []))
        .map((file) => [file.id, file]),
    )

    for (const file of unique.values()) {
      if (!ports.active()) {
        throw new Error('连接已切换，请重新导出')
      }

      if (
        file.unavailableReason ||
        !Number.isSafeInteger(file.size) ||
        file.size <= 0 ||
        file.size > 20 * 1024 * 1024 ||
        total + file.size > 50 * 1024 * 1024 ||
        files.length >= 1000
      ) {
        resources.set(file.id, {
          reason: file.unavailableReason || '附件超过导出大小限制',
        })

        missing++

        continue
      }

      try {
        const base64 = await ports.file(file)
        const data = new Uint8Array(uni.base64ToArrayBuffer(base64))

        if (data.length !== file.size) {
          throw new Error('附件内容不完整')
        }
        const name =
          'attachments/' +
          String(files.length + 1).padStart(3, '0') +
          '-' +
          exportName(file.name)

        files.push({ name, data })

        total += data.length

        resources.set(file.id, { path: name })
      } catch (cause) {
        resources.set(file.id, {
          reason: cause instanceof Error ? cause.message : '附件无法读取',
        })

        missing++
      }
    }
  }

  if (!ports.active()) {
    throw new Error('连接已切换，请重新导出')
  }
  const markdown = exportUtf8(conversationMarkdown(thread, resources))

  if (markdown.length > 20 * 1024 * 1024) {
    throw new Error('会话正文超过 20 MB，请分段导出')
  }
  const name = '会话-' + exportName(thread.name)

  return {
    name: name + (attachments ? '.zip' : '.md'),
    mime: attachments ? 'application/zip' : 'text/markdown;charset=utf-8',
    data: attachments
      ? exportZip([{ name: '会话.md', data: markdown }, ...files])
      : markdown,
    missing,
  }
}
