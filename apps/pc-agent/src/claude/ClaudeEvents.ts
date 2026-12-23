import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type {
  RemoteContextUsage,
  RemoteFileChange,
  RemoteItem,
  RemoteTurn,
} from '@coder/protocol/remote'
import type { ClaudeFrame } from './ClaudeProcess'

/** Read an optional JSON object without trusting the CLI's nested shape.
 * @param value Arbitrary JSON value.
 */
export function claudeObject(value: unknown): ClaudeFrame {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as ClaudeFrame)
    : {}
}

/** Extract only real text blocks from a tool response.
 * @param value Text or Anthropic content blocks.
 */
export function claudeText(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }

  return Array.isArray(value)
    ? value
        .map((block) => String(claudeObject(block).text || ''))
        .filter(Boolean)
        .join('\n')
    : ''
}

/** Translate Claude events into existing remote messages, with stable item IDs. */
export class ClaudeEvents {
  private tools = new Map<string, { name: string; input: ClaudeFrame }>()
  private messageId = ''
  private blocks = new Map<number, RemoteItem>()
  // 按消息记录尚未对账的流式文本块；完整消息逐块下发，数组下标与流式下标不一致。
  private streamed = new Map<string, RemoteItem[]>()
  private changes = new Map<string, RemoteFileChange>()
  private committedChanges: RemoteFileChange[] = []
  compacted = false

  /** Bind events to one remote turn.
   * @param threadId Owned session identifier.
   * @param turn Mutable remote turn recorded by the adapter.
   * @param cwd Verified project directory for file snapshots.
   * @param emit Existing WebSocket event broadcaster.
   * @param context Store the latest real request-context measurement.
   * @param computer Record desktop screenshots and audit metadata before broadcasting.
   */
  constructor(
    private threadId: string,
    private turn: RemoteTurn,
    private cwd: string,
    private emit: (action: string, payload: ClaudeFrame) => void,
    private context: (usage: RemoteContextUsage) => void,
    private computer?: (
      item: RemoteItem,
      content: unknown,
      name: string,
      input: unknown,
      error?: string,
    ) => void,
  ) {}

  /** Update or insert an execution item and send its full current state.
   * @param item Normalized mobile execution item.
   */
  item(item: RemoteItem) {
    const previous = this.turn.items.find((entry) => entry.id === item.id)

    if (previous) {
      Object.assign(previous, item)
    } else {
      this.turn.items.push(item)
    }

    this.emit('turn.item', {
      threadId: this.threadId,
      turnId: this.turn.id,
      item: { ...item },
    })
  }

  /** Record real file tool input without reading files outside the project.
   * @param id Tool-use identifier.
   * @param name Tool name emitted by Claude.
   * @param input Tool arguments emitted by Claude.
   */
  private fileChange(id: string, name: string, input: ClaudeFrame) {
    if (
      !['Edit', 'Write', 'MultiEdit'].includes(name) ||
      typeof input.file_path !== 'string'
    ) {
      return
    }

    const path = resolve(this.cwd, input.file_path)
    const within = relative(
      realpathSync(this.cwd),
      existsSync(path) ? realpathSync(path) : path,
    )

    if (
      !within ||
      isAbsolute(within) ||
      within === '..' ||
      within.startsWith('..' + sep)
    ) {
      return
    }

    if (
      existsSync(path) &&
      (!statSync(path).isFile() || statSync(path).size > 1024 * 1024)
    ) {
      return
    }

    const original = existsSync(path) ? readFileSync(path, 'utf8') : ''
    let updated = original

    if (name === 'Write' && typeof input.content === 'string') {
      updated = input.content
    } else {
      const edits =
        name === 'MultiEdit' && Array.isArray(input.edits)
          ? input.edits
          : [input]

      for (const edit of edits) {
        const args = claudeObject(edit)

        if (
          typeof args.old_string !== 'string' ||
          !args.old_string ||
          typeof args.new_string !== 'string' ||
          !updated.includes(args.old_string)
        ) {
          return
        }

        updated =
          args.replace_all === true
            ? updated.split(args.old_string).join(args.new_string)
            : updated.replace(args.old_string, () => String(args.new_string))
      }
    }

    if (original === updated || Buffer.byteLength(updated) > 1024 * 1024) {
      return
    }

    const oldLines = original
      ? original.replace(new RegExp('\\r\\n', 'g'), '\n').split('\n')
      : []
    const newLines = updated
      ? updated.replace(new RegExp('\\r\\n', 'g'), '\n').split('\n')
      : []
    const normalized = within.replace(new RegExp('\\\\', 'g'), '/')
    const diff = [
      'diff --git a/' + normalized + ' b/' + normalized,
      '--- ' + (existsSync(path) ? 'a/' + normalized : '/dev/null'),
      '+++ b/' + normalized,
      `@@ -${oldLines.length ? 1 : 0},${oldLines.length} +${newLines.length ? 1 : 0},${newLines.length} @@`,
      ...oldLines.map((line) => '-' + line),
      ...newLines.map((line) => '+' + line),
    ].join('\n')

    this.changes.set(id, {
      path: normalized,
      diff,
      kind: existsSync(path) ? 'update' : 'add',
    })
  }

  /** Translate a complete assistant block, including streamed-message reconciliation.
   * @param block Anthropic assistant content block.
   * @param id Stable text-block or tool-use identifier.
   */
  private assistantBlock(block: ClaudeFrame, id: string) {
    if (block.type === 'text' || block.type === 'thinking') {
      this.item({
        id,
        type: block.type === 'text' ? 'agentMessage' : 'reasoning',
        text: String(block.text || block.thinking || ''),
        status: 'completed',
      })
    } else if (block.type === 'tool_use') {
      const input = claudeObject(block.input)
      const name = String(block.name || 'Tool')
      const type = ['Bash', 'PowerShell'].includes(name)
        ? 'commandExecution'
        : ['Edit', 'Write', 'MultiEdit'].includes(name)
          ? 'fileChange'
          : 'toolCall'
      const text =
        type === 'commandExecution'
          ? String(input.command || '')
          : name + '\n' + JSON.stringify(input, null, 2).slice(0, 20000)

      this.fileChange(id, name, input)

      const item = { id, type, text, status: 'inProgress' }

      this.tools.set(id, { name, input })

      this.computer?.(item, undefined, name, input)

      this.item(item)
    }
  }

  /** 取出完整消息文本块对应的流式消息标识，按类型和到达顺序一一对应。
   * @param messageId 完整消息的标识。
   * @param block 完整消息中的单个内容块。
   */
  private streamedId(messageId: string, block: ClaudeFrame) {
    const type = block.type === 'text' ? 'agentMessage' : 'reasoning'
    const pending = this.streamed.get(messageId)

    if (!pending || (block.type !== 'text' && block.type !== 'thinking')) {
      return ''
    }

    const index = pending.findIndex((item) => item.type === type)

    if (index < 0) {
      return ''
    }

    const [item] = pending.splice(index, 1)

    return item.id
  }

  /** Convert streaming and full-message frames, skipping subagent transcripts.
   * @param frame Raw Claude JSON event.
   */
  receive(frame: ClaudeFrame) {
    if (frame.parent_tool_use_id) {
      return
    }

    if (frame.type === 'stream_event') {
      const event = claudeObject(frame.event)
      const index = Number(event.index)

      if (event.type === 'message_start') {
        this.messageId = String(
          claudeObject(event.message).id || frame.uuid || '',
        )

        this.blocks.clear()
      } else if (event.type === 'content_block_start') {
        const block = claudeObject(event.content_block)
        const id = String(block.id || this.messageId + ':' + index)
        const item: RemoteItem = {
          id,
          type: block.type === 'thinking' ? 'reasoning' : 'agentMessage',
          text: String(block.text || block.thinking || ''),
          status: 'inProgress',
        }

        if (block.type === 'text' || block.type === 'thinking') {
          this.blocks.set(index, item)

          this.streamed.set(this.messageId, [
            ...(this.streamed.get(this.messageId) || []),
            item,
          ])

          this.item(item)
        }
      } else if (event.type === 'content_block_delta') {
        const delta = claudeObject(event.delta)
        const item = this.blocks.get(index)
        const text =
          delta.type === 'text_delta'
            ? delta.text
            : delta.type === 'thinking_delta'
              ? delta.thinking
              : ''

        if (item && typeof text === 'string') {
          item.text += text
          const stored = this.turn.items.find((entry) => entry.id === item.id)

          if (stored) {
            stored.text = item.text
          }

          this.emit('turn.delta', {
            threadId: this.threadId,
            turnId: this.turn.id,
            itemId: item.id,
            type: item.type,
            delta: text,
          })
        }
      } else if (event.type === 'content_block_stop') {
        const item = this.blocks.get(index)

        if (item) {
          this.item({ ...item, status: 'completed' })
        }
      }
    } else if (frame.type === 'assistant') {
      const message = claudeObject(frame.message)
      const id = String(message.id || frame.uuid || '')

      if (Array.isArray(message.content)) {
        message.content.forEach((value, index) => {
          const block = claudeObject(value)

          this.assistantBlock(
            block,
            String(block.id || this.streamedId(id, block) || id + ':' + index),
          )
        })
      }

      const usage = claudeObject(message.usage)
      const usedTokens =
        Number(usage.input_tokens || 0) +
        Number(usage.cache_creation_input_tokens || 0) +
        Number(usage.cache_read_input_tokens || 0)

      if (usedTokens > 0 && Number.isSafeInteger(usedTokens)) {
        this.context({ usedTokens, contextWindow: null, updatedAt: Date.now() })
      }
    } else if (frame.type === 'user') {
      const content = claudeObject(frame.message).content

      if (Array.isArray(content)) {
        for (const value of content) {
          const block = claudeObject(value)

          if (block.type !== 'tool_result') {
            continue
          }

          const id = String(block.tool_use_id || '')
          const previous = this.turn.items.find((item) => item.id === id)
          const change = this.changes.get(id)

          if (previous) {
            const item = {
              ...previous,
              text:
                previous.text +
                '\n' +
                claudeText(block.content).slice(0, 60000),
              status: block.is_error ? 'failed' : 'completed',
              changes: !block.is_error && change ? [change] : undefined,
            }
            const tool = this.tools.get(id)

            if (tool) {
              this.computer?.(
                item,
                block.content,
                tool.name,
                tool.input,
                block.is_error ? claudeText(block.content) : undefined,
              )
            }

            this.item(item)
          }

          if (!block.is_error && change) {
            this.committedChanges.push(change)

            this.emit('turn.diff', {
              threadId: this.threadId,
              turnId: this.turn.id,
              diff: this.committedChanges
                .map((entry) => entry.diff)
                .join('\n\n'),
            })
          }

          this.changes.delete(id)
        }
      }
    } else if (
      frame.type === 'system' &&
      frame.subtype === 'compact_boundary'
    ) {
      this.compacted = true

      this.item({
        id: String(frame.uuid || this.turn.id + ':compact'),
        type: 'contextCompaction',
        text: '上下文已压缩',
        status: 'completed',
      })

      this.emit('thread.compacted', { threadId: this.threadId })
    }
  }
}
