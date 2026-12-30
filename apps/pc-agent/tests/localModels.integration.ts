import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync, zstdDecompressSync } from 'node:zlib'
import { startLocalChatBridge } from '../src/api/localChatBridge'
import { resolveCodexBinary } from '../src/config/codex'
import { apiConnectionEnvironment } from '../src/api/environment'

test(
  '真实 Codex 直接使用本地 Responses 接口和配置的模型',
  { timeout: 60000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'coder-local-responses-'))
    const seen: {
      path?: string
      key?: string
      body: Record<string, unknown>
    }[] = []
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/v1/responses') {
        res.writeHead(404).end()

        return
      }

      const chunks: Buffer[] = []

      for await (const chunk of req) {
        chunks.push(chunk)
      }
      const raw = Buffer.concat(chunks)
      const encoding = req.headers['content-encoding']
      const body = JSON.parse(
        (encoding === 'zstd'
          ? zstdDecompressSync(raw)
          : encoding === 'gzip'
            ? gunzipSync(raw)
            : raw
        ).toString('utf8'),
      )

      seen.push({ path: req.url, key: req.headers.authorization, body })

      const part = {
        type: 'output_text',
        text: '本地 Responses 已连接',
        annotations: [],
      }
      const item = {
        id: 'msg_fixture',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [part],
      }
      const response = {
        id: 'resp_fixture',
        object: 'response',
        model: body.model,
      }
      const events = [
        {
          type: 'response.created',
          response: { ...response, status: 'in_progress', output: [] },
        },
        {
          type: 'response.output_item.added',
          output_index: 0,
          item: { ...item, status: 'in_progress', content: [] },
        },
        {
          type: 'response.output_text.delta',
          item_id: item.id,
          output_index: 0,
          content_index: 0,
          delta: part.text,
        },
        { type: 'response.output_item.done', output_index: 0, item },
        {
          type: 'response.completed',
          response: {
            ...response,
            status: 'completed',
            output: [item],
            usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
          },
        },
      ]

      res.writeHead(200, { 'Content-Type': 'text/event-stream' })

      res.end(
        events
          .map((event) => 'data: ' + JSON.stringify(event) + '\n\n')
          .join(''),
      )
    })

    server.listen(0, '127.0.0.1')

    t.after(async () => {
      server.closeAllConnections()

      server.close()

      await rm(root, { recursive: true, force: true, maxRetries: 5 })
    })

    await once(server, 'listening')
    const environment = apiConnectionEnvironment(
      {
        id: 'api-eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
        name: 'Local Responses',
        type: 'codex',
        kind: 'local',
        localProtocol: 'responses',
        model: 'fixture-local-responses',
        baseUrl:
          'http://127.0.0.1:' +
          (server.address() as { port: number }).port +
          '/v1',
        apiKey: 'fixture-key',
      },
      root,
      process.env,
      0,
    )
    const child = spawn(
      resolveCodexBinary(),
      ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '-'],
      {
        cwd: root,
        env: environment,
        windowsHide: true,
        stdio: 'pipe',
      },
    )

    t.after(() => {
      child.kill()
    })
    let stdout = ''
    let stderr = ''

    child.stdout.on('data', (chunk) => {
      stdout += chunk

      if (
        stdout.includes('"type":"turn.completed"') ||
        stdout.includes('"type":"turn.failed"')
      ) {
        child.kill()
      }
    })

    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })

    child.stdin.end('Reply briefly using the local Responses endpoint.')

    await once(child, 'close')

    assert.ok(
      stdout.includes('"type":"turn.completed"'),
      (stdout + stderr).slice(-5000),
    )

    assert.ok(stdout.includes('本地 Responses 已连接'))

    assert.equal(seen.length, 1)

    assert.equal(seen[0].path, '/v1/responses')

    assert.equal(seen[0].key, 'Bearer fixture-key')

    assert.equal(seen[0].body.model, 'fixture-local-responses')

    assert.ok(Array.isArray(seen[0].body.input))
  },
)

test(
  '真实 Codex 通过本地 Chat Completions 适配写入文件，再读取工具结果完成答复',
  { timeout: 60000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'coder-local-cli-'))

    const seen: Record<string, unknown>[] = []
    const upstream = createServer(async (req, res) => {
      if (req.method === 'GET') {
        res.writeHead(404).end()

        return
      }
      let text = ''

      for await (const chunk of req) {
        text += chunk
      }
      const body = JSON.parse(text)

      seen.push(body)

      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const tools = body.tools as {
        function: { name: string; parameters: Record<string, unknown> }
      }[]
      const patch = tools?.find((tool) => tool.function.name === 'exec_command')

      if (seen.length === 1 && patch) {
        const args = JSON.stringify({
          cmd: "Set-Content -LiteralPath 'local-proof.txt' -Value 'local bridge works' -NoNewline",
          shell: 'powershell.exe',
          max_output_tokens: 500,
        })

        res.end(
          'data: ' +
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_patch',
                        type: 'function',
                        function: {
                          name: patch.function.name,
                          arguments: args,
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            }) +
            '\n\ndata: [DONE]\n\n',
        )
      } else {
        res.end(
          'data: {"choices":[{"delta":{"content":"本地测试完成"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        )
      }
    })

    upstream.listen(0, '127.0.0.1')

    await once(upstream, 'listening')
    const bridge = await startLocalChatBridge({
      id: ('api-' + 'f'.repeat(32)) as `api-${string}`,
      type: 'codex',
      name: 'Fixture',
      model: 'gpt-5.4',
      baseUrl:
        'http://127.0.0.1:' +
        (upstream.address() as { port: number }).port +
        '/v1',
      apiKey: '',
      kind: 'local',
      localProtocol: 'chat_completions',
    })
    const resource: { stop?: () => void } = {}

    t.after(async () => {
      resource.stop?.()

      bridge.close()

      upstream.closeAllConnections()

      upstream.close()

      await rm(root, { recursive: true, force: true, maxRetries: 5 })
    })

    const environment = apiConnectionEnvironment(
      {
        id: ('api-' + 'f'.repeat(32)) as `api-${string}`,
        name: 'Fixture',
        model: 'gpt-5.4',
        type: 'codex',
        kind: 'local',
        localProtocol: 'chat_completions',
        baseUrl: bridge.baseUrl,
        apiKey: bridge.apiKey,
      },
      root,
      process.env,
      0,
    )
    const child = spawn(
      resolveCodexBinary(),
      ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '-'],
      {
        cwd: root,
        windowsHide: true,
        env: environment,
        stdio: 'pipe',
      },
    )
    let stdout = ''
    let stderr = ''

    resource.stop = () => child.kill()

    child.stdout.on('data', (chunk) => {
      stdout += chunk

      if (
        stdout.includes('"type":"turn.completed"') ||
        stdout.includes('"type":"turn.failed"')
      ) {
        child.kill()
      }
    })

    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })

    child.stdin.end(
      'Create local-proof.txt containing local bridge works, then confirm completion.',
    )

    await once(child, 'close')

    assert.match(
      stdout,
      new RegExp('"type":"turn.completed"'),
      (stdout + stderr).slice(-5000),
    )

    assert.equal(
      await readFile(join(root, 'local-proof.txt'), 'utf8'),
      'local bridge works',
    )

    assert.ok(seen.length >= 2)

    assert.ok(
      (seen[1].messages as { role: string }[]).some(
        (message) => message.role === 'tool',
      ),
    )

    assert.match(stdout, new RegExp('本地测试完成'))
  },
)
