import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

test('真实 Deep Code 引擎：发送前自动压缩、超限原地恢复、手动压缩均保留同一会话', async (t) => {
  const entry = process.env.CODER_DEEPCODE_TEST_CLI

  assert.ok(entry, '需指定 CODER_DEEPCODE_TEST_CLI，测试只请求本地模拟 API')
  const root = mkdtempSync(join(tmpdir(), 'coder-deepcode-native-'))
  const requests = []
  let overflow = false
  let summaries = 0
  let responses = 0
  const server = createServer(async (request, response) => {
    if (request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'application/json' })

      response.end(
        JSON.stringify({
          data: [{ id: 'deepseek-flash', context_window: 1048576 }],
        }),
      )

      return
    }
    let body = ''

    for await (const chunk of request) {
      body += chunk
    }
    const input = JSON.parse(body)

    requests.push(input)
    const summary = input.tool_choice === 'none' && input.max_tokens > 0

    if (overflow && !summary && input.tools?.length) {
      overflow = false

      response.writeHead(400, { 'Content-Type': 'application/json' })

      response.end(
        JSON.stringify({
          error: {
            message:
              "This model's maximum context length is 1048576 tokens. However, you requested 1152365 tokens (1152365 in the messages, 0 in the completion).",
            type: 'invalid_request_error',
            code: 'invalid_request_error',
          },
        }),
      )

      return
    }

    if (summary) {
      summaries++
    } else if (input.tools?.length) {
      responses++
    }
    const content = summary
      ? '已完成：准备项目。待继续：处理用户任务。保留所有用户约束。'
      : !input.tools?.length
        ? '测试会话'
        : responses === 1
          ? '原始记录。'.repeat(40000)
          : '后续任务已完成。'
    const result = {
      id: 'offline',
      object: 'chat.completion',
      model: 'deepseek-flash',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content },
          finish_reason: 'stop',
        },
      ],
      usage: {
        prompt_tokens: 1000,
        completion_tokens: content.length,
        total_tokens: 1000 + content.length,
      },
    }

    if (!input.stream) {
      response.writeHead(200, { 'Content-Type': 'application/json' })

      response.end(JSON.stringify(result))

      return
    }

    response.writeHead(200, { 'Content-Type': 'text/event-stream' })

    response.write(
      'data: ' +
        JSON.stringify({
          ...result,
          choices: [
            {
              index: 0,
              delta: { role: 'assistant', content },
              finish_reason: 'stop',
            },
          ],
        }) +
        '\n\n',
    )

    response.end('data: [DONE]\n\n')
  })

  await new Promise((done) => server.listen(0, '127.0.0.1', done))

  t.after(async () => {
    server.closeAllConnections()

    server.close()

    assert.ok(root.startsWith(join(tmpdir(), 'coder-deepcode-native-')))

    rmSync(root, { recursive: true, force: true })
  })

  mkdirSync(join(root, '.deepcode'))

  writeFileSync(
    join(root, '.deepcode/settings.json'),
    JSON.stringify({
      env: {
        API_KEY: 'offline-test-key',
        BASE_URL: 'http://127.0.0.1:' + server.address().port,
        MODEL: 'deepseek-flash',
      },
      contextWindow: 1048576,
      autoCompactWindow: 20000,
      retainTokens: 0,
      mcpServers: {},
      telemetryEnabled: false,
      permissions: { defaultMode: 'allowAll', allow: [], ask: [], deny: [] },
    }),
  )
  const runner = fileURLToPath(
    new URL('../deepcode-runner.mjs', import.meta.url),
  )

  /** 在隔离目录启动真实引擎，清除继承的账户配置。
   * @param mode 普通任务或手动压缩。
   * @param sessionId 需要恢复的原生会话。
   */
  async function run(mode, sessionId = '') {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !key.startsWith('DEEPCODE_'),
      ),
    )
    const child = spawn(
      process.execPath,
      [runner, mode, resolve(entry), sessionId],
      {
        cwd: root,
        env: {
          ...env,
          HOME: root,
          USERPROFILE: root,
          DEEPCODE_TELEMETRY_ENABLED: '0',
        },
        windowsHide: true,
      },
    )
    let stdout = ''
    let stderr = ''

    child.stdout.on('data', (value) => {
      stdout += value
    })

    child.stderr.on('data', (value) => {
      stderr += value
    })

    child.stdin.end('继续用户任务')

    const code = await new Promise((done, reject) => {
      child.once('error', reject)

      child.once('close', done)
    })

    if (code !== 0) {
      process.stderr.write(stderr)
    }

    assert.equal(code, 0, stderr)

    return stdout
  }

  await run('run')
  const project = readdirSync(join(root, '.deepcode/projects'))[0]
  const directory = join(root, '.deepcode/projects', project)
  const indexPath = join(directory, 'sessions-index.json')
  const id = JSON.parse(readFileSync(indexPath, 'utf8')).entries[0].id
  const automatic = await run('run', id)

  assert.match(automatic, new RegExp('compacting'))

  assert.ok(summaries > 0, '大上下文在下一次正常请求前先调用原生摘要')
  const before = summaries

  overflow = true

  await run('run', id)

  assert.ok(summaries > before, '服务端超限触发摘要后继续同一次任务')

  assert.equal(responses, 3, '用户任务没有被再次提交或重复执行')

  await run('compact', id)
  const index = JSON.parse(readFileSync(indexPath, 'utf8'))

  assert.equal(index.entries.length, 1)

  assert.equal(index.entries[0].id, id)

  const messages = readFileSync(join(directory, id + '.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))

  assert.ok(messages.some((message) => message.meta?.isSummary))

  assert.equal(
    messages.filter(
      (message) =>
        message.role === 'user' && message.content === '继续用户任务',
    ).length,
    3,
  )
})
