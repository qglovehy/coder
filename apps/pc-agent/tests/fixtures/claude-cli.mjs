import { createInterface } from 'node:readline'
import { appendFileSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

const args = process.argv.slice(2)
const sessionIndex = args.includes('--session-id')
  ? args.indexOf('--session-id')
  : args.indexOf('--resume')
const sessionId = sessionIndex >= 0 ? args[sessionIndex + 1] : randomUUID()
let currentPrompt = ''
let timer
let question

/** Emit a fixture frame through the real child-process stdout.
 * @param frame JSON protocol message.
 */
function emit(frame) {
  process.stdout.write(JSON.stringify(frame) + '\n')
}

/** Record process arguments and selected environment without exposing real credentials. */
function recordLaunch() {
  if (process.env.CLAUDE_FIXTURE_LOG) {
    const promptFile = args[args.indexOf('--append-system-prompt-file') + 1]

    appendFileSync(
      process.env.CLAUDE_FIXTURE_LOG,
      JSON.stringify({
        args,
        configDirectory: process.env.CLAUDE_CONFIG_DIR,
        ...(args.includes('--append-system-prompt-file')
          ? { filePrompt: readFileSync(promptFile, 'utf8') }
          : {}),
      }) + '\n',
    )
  }
}

/** Finish the current fixture prompt with the result type used by Claude.
 * @param isError Whether to simulate an API failure.
 */
function result(isError = false) {
  emit({
    type: 'result',
    subtype: 'success',
    session_id: sessionId,
    is_error: isError,
    result: isError ? 'Authentication required' : '完成',
    duration_ms: 42,
  })
}

/** Stream a response with both deltas and the complete final assistant message.
 * @param text Expected assistant reply.
 */
function reply(text) {
  const messageId = randomUUID()

  emit({
    type: 'stream_event',
    session_id: sessionId,
    event: { type: 'message_start', message: { id: messageId } },
  })

  emit({
    type: 'stream_event',
    session_id: sessionId,
    event: {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    },
  })

  emit({
    type: 'stream_event',
    session_id: sessionId,
    event: {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text },
    },
  })

  emit({
    type: 'stream_event',
    session_id: sessionId,
    event: { type: 'content_block_stop', index: 0 },
  })

  emit({
    type: 'assistant',
    session_id: sessionId,
    message: {
      id: messageId,
      content: [{ type: 'text', text }],
      usage: { input_tokens: 12, cache_read_input_tokens: 8 },
    },
  })

  result()
}

recordLaunch()
const input = createInterface({ input: process.stdin })

input.on('line', (line) => {
  const frame = JSON.parse(line)

  if (frame.type === 'control_request') {
    if (frame.request.subtype === 'initialize') {
      emit({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: frame.request_id,
          response: {
            models: [
              {
                value: 'default',
                displayName: 'Claude fixture',
                supportsEffort: true,
                supportedEffortLevels: ['low', 'high'],
                supportsFastMode: true,
              },
            ],
            commands: [{ name: 'compact' }],
            fast_mode_state:
              args.includes('--settings') &&
              JSON.parse(args[args.indexOf('--settings') + 1]).fastMode
                ? 'on'
                : 'off',
          },
        },
      })
    } else if (frame.request.subtype === 'interrupt') {
      clearTimeout(timer)

      emit({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: frame.request_id,
          response: {},
        },
      })

      result()
    }

    return
  }

  if (frame.type === 'control_response' && question) {
    if (process.env.CLAUDE_FIXTURE_LOG) {
      appendFileSync(
        process.env.CLAUDE_FIXTURE_LOG,
        JSON.stringify({ permission: frame.response.response }) + '\n',
      )
    }

    question = undefined

    reply('收到答案')

    return
  }

  if (frame.type !== 'user') {
    return
  }

  emit({ ...frame, session_id: sessionId })

  currentPrompt = frame.message.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n')

  if (process.env.CLAUDE_FIXTURE_LOG) {
    appendFileSync(
      process.env.CLAUDE_FIXTURE_LOG,
      JSON.stringify({ promptContent: frame.message.content }) + '\n',
    )
  }

  if (currentPrompt.startsWith('分析项目并用组件列出模块')) {
    const format =
      currentPrompt.includes('<coder_answer_format>') &&
      currentPrompt.includes('coder-mixed-v1')

    reply(
      format
        ? [
            '项目模块如下。',
            '```coder-mixed-v1',
            JSON.stringify({ type: 'list', items: ['前端工作台', '本地代理'] }),
            '```',
          ].join('\n')
        : '项目包括前端工作台和本地代理。',
    )

    return
  }

  if (currentPrompt === 'UTF8_SPLIT') {
    const id = randomUUID()

    emit({
      type: 'stream_event',
      session_id: sessionId,
      event: { type: 'message_start', message: { id } },
    })

    emit({
      type: 'stream_event',
      session_id: sessionId,
      event: {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      },
    })
    const delta = Buffer.from(
      JSON.stringify({
        type: 'stream_event',
        session_id: sessionId,
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: '中文 😀' },
        },
      }) + '\n',
    )
    const split = delta.indexOf(Buffer.from('😀')) + 2

    process.stdout.write(delta.subarray(0, split))

    timer = setTimeout(() => {
      process.stdout.write(delta.subarray(split))

      emit({
        type: 'assistant',
        session_id: sessionId,
        message: { id, content: [{ type: 'text', text: '中文 😀' }] },
      })

      result()
    }, 20)

    return
  }

  if (currentPrompt === 'HOLD') {
    return
  }

  if (currentPrompt === 'SUBAGENT') {
    emit({
      type: 'assistant',
      session_id: 'child-session',
      parent_tool_use_id: 'child-tool',
      message: {
        id: 'child-message',
        content: [{ type: 'text', text: '子任务输出' }],
      },
    })

    emit({
      type: 'result',
      session_id: 'child-session',
      parent_tool_use_id: 'child-tool',
      subtype: 'success',
    })
  }

  if (currentPrompt === 'AUTH_ERROR') {
    result(true)

    return
  }

  if (currentPrompt === 'BAD_JSON') {
    process.stdout.write('{bad json}\n')

    return
  }

  if (currentPrompt === 'EXIT') {
    process.stderr.write('fixture unexpectedly exited')

    process.exit(2)
  }

  if (currentPrompt === 'PERMISSION') {
    question = randomUUID()

    emit({
      type: 'control_request',
      request_id: question,
      request: {
        subtype: 'can_use_tool',
        tool_name: 'Edit',
        tool_use_id: randomUUID(),
        input: {
          file_path: 'test.txt',
          old_string: 'before',
          new_string: 'after',
        },
      },
    })

    return
  }

  if (currentPrompt === 'ASK') {
    question = randomUUID()

    emit({
      type: 'control_request',
      request_id: question,
      request: {
        subtype: 'can_use_tool',
        tool_name: 'AskUserQuestion',
        tool_use_id: randomUUID(),
        input: {
          questions: [
            {
              header: '选择',
              question: '使用哪个方案？',
              options: [
                { label: 'A', description: '第一个方案' },
                { label: 'B', description: '第二个方案' },
              ],
            },
          ],
        },
      },
    })

    return
  }

  if (currentPrompt === '/compact' && !process.env.CLAUDE_FIXTURE_NO_COMPACT) {
    emit({
      type: 'system',
      subtype: 'compact_boundary',
      uuid: randomUUID(),
      session_id: sessionId,
    })
  }

  timer = setTimeout(
    () => reply('回复：' + currentPrompt + ' 😀'),
    currentPrompt === 'SLOW' ? 180 : 15,
  )
})

input.on('close', () => {
  clearTimeout(timer)

  process.exit(0)
})
