import type { RemoteItem, RemoteTurn } from '@coder/protocol/remote'
import { acpObject, type AcpFrame } from './AcpProcess'

/** 将 ACP 的文件前后文本转换成合法的统一 diff，保留末尾换行语义。
 * @param path CLI 报告的文件路径。
 * @param oldText 修改前正文，新增文件时为空。
 * @param newText 修改后正文，删除文件时为空。
 */
export function acpDiff(path: string, oldText: string, newText: string) {
  const lines = (text: string) => {
    const values = text ? text.split('\n') : []

    if (text.endsWith('\n')) {
      values.pop()
    }

    return values
  }
  const before = lines(oldText)
  const after = lines(newText)
  const removed = before.map((line) => '-' + line)
  const added = after.map((line) => '+' + line)

  if (before.length && !oldText.endsWith('\n')) {
    removed.push('\\ No newline at end of file')
  }

  if (after.length && !newText.endsWith('\n')) {
    added.push('\\ No newline at end of file')
  }

  return [
    '--- ' + path,
    '+++ ' + path,
    '@@ -' +
      (before.length ? 1 : 0) +
      ',' +
      before.length +
      ' +' +
      (after.length ? 1 : 0) +
      ',' +
      after.length +
      ' @@',
    ...removed,
    ...added,
  ].join('\n')
}

/** 将 ACP 会话更新转换为现有手机协议，工具更新保留缺省字段。 */
export class AcpEvents {
  private tools = new Map<string, { name: string; input: unknown }>()
  private message?: RemoteItem

  /** 连接当前轮次和事件出口。
   * @param threadId 远程会话标识。
   * @param turn 当前正在执行的轮次。
   * @param emit 向手机广播规范化事件的回调。
   * @param computer 保存真实截图和桌面操作日志的可选回调。
   */
  constructor(
    private threadId: string,
    private turn: RemoteTurn,
    private emit: (action: string, payload: AcpFrame) => void,
    private computer?: (
      item: RemoteItem,
      update: AcpFrame,
      name: string,
      input: unknown,
    ) => void,
  ) {}

  /** 处理文本、思考、工具和计划的增量更新。
   * @param update ACP session/update 中的 update 对象。
   */
  receive(update: AcpFrame) {
    const type = String(update.sessionUpdate || '')

    if (type === 'agent_message_chunk' || type === 'agent_thought_chunk') {
      const content = acpObject(update.content)

      if (content.type !== 'text' || typeof content.text !== 'string') {
        return
      }

      const itemType =
        type === 'agent_message_chunk' ? 'agentMessage' : 'reasoning'
      const id = typeof update.messageId === 'string' ? update.messageId : ''

      if (
        !this.message ||
        this.message.type !== itemType ||
        (id && this.message.id !== id)
      ) {
        this.message = {
          id: id || this.turn.id + '-message-' + this.turn.items.length,
          type: itemType,
          text: '',
        }

        this.turn.items.push(this.message)

        this.emit('turn.item', {
          threadId: this.threadId,
          turnId: this.turn.id,
          item: { ...this.message },
        })
      }

      this.message.text += content.text

      this.emit('turn.delta', {
        threadId: this.threadId,
        turnId: this.turn.id,
        itemId: this.message.id,
        type: itemType,
        delta: content.text,
      })

      return
    }

    if (type === 'tool_call' || type === 'tool_call_update') {
      this.message = undefined
      const id = String(update.toolCallId || '')

      if (!id) {
        throw new Error('ACP 工具更新缺少标识')
      }

      let item = this.turn.items.find((entry) => entry.id === id)

      if (!item) {
        item = {
          id,
          type: update.kind === 'execute' ? 'commandExecution' : 'mcpToolCall',
          text: '',
        }

        this.turn.items.push(item)
      }

      if (typeof update.title === 'string') {
        item.text = update.title
      }

      if (type === 'tool_call') {
        this.tools.set(id, {
          name: String(update.title || ''),
          input: update.rawInput,
        })
      }

      if (typeof update.status === 'string') {
        item.status =
          update.status === 'in_progress' ? 'inProgress' : update.status
      }

      if (Array.isArray(update.content)) {
        const output = update.content
          .map((value) => {
            const part = acpObject(value)
            const content = acpObject(part.content)

            return part.type === 'content' && content.type === 'text'
              ? String(content.text || '')
              : ''
          })
          .filter(Boolean)
          .join('\n')

        if (output) {
          item.text = output
        }

        const changes = update.content
          .filter((value) => acpObject(value).type === 'diff')
          .map((value) => {
            const part = acpObject(value)
            const oldText = typeof part.oldText === 'string' ? part.oldText : ''
            const newText = typeof part.newText === 'string' ? part.newText : ''

            return {
              path: String(part.path || ''),
              diff: acpDiff(String(part.path || ''), oldText, newText),
            }
          })
          .filter((change) => change.path)

        if (changes.length) {
          item.type = 'fileChange'

          item.changes = changes
        }
      }

      const tool = this.tools.get(id)

      this.computer?.(
        item,
        update,
        tool?.name || String(update.title || ''),
        tool?.input,
      )

      this.emit('turn.item', {
        threadId: this.threadId,
        turnId: this.turn.id,
        item: structuredClone(item),
      })

      return
    }

    if (type === 'plan' && Array.isArray(update.entries)) {
      const id = this.turn.id + '-plan'
      let item = this.turn.items.find((entry) => entry.id === id)

      if (!item) {
        item = { id, type: 'plan', text: '' }

        this.turn.items.push(item)
      }

      item.text = update.entries
        .map((entry) => {
          const value = acpObject(entry)

          return (
            '- [' +
            (value.status === 'completed' ? 'x' : ' ') +
            '] ' +
            String(value.content || '')
          )
        })
        .join('\n')

      this.emit('turn.item', {
        threadId: this.threadId,
        turnId: this.turn.id,
        item: { ...item },
      })
    }
  }
}
