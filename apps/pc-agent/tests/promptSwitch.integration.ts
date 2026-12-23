import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { CodexAdapter } from '../src/codex/CodexAdapter'
import { CodexRpcClient } from '../src/codex/CodexRpcClient'
import { JsonLineBuffer } from '../src/codex/JsonLineBuffer'
import { resolveCodexBinary } from '../src/config/codex'
import { submitTurn } from '../src/handlers/turn.handler'

test(
  '真实 Codex 在首轮前及后续轮次切换提示词后，模型请求收到新指令',
  { timeout: 35000 },
  async (context) => {
    const home = await mkdtemp(join(tmpdir(), 'coder-prompt-switch-'))
    const requests: Record<string, unknown>[] = []
    const resources: { stopCli?: () => Promise<void> } = {}
    const upstream = createServer(async (request, response) => {
      if (request.method !== 'POST' || request.url !== '/v1/responses') {
        response.writeHead(404).end()

        return
      }
      const chunks: Buffer[] = []

      for await (const chunk of request) {
        chunks.push(chunk)
      }

      requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      const id = 'fixture-response-' + requests.length
      const message = {
        id: 'fixture-message-' + requests.length,
        type: 'message',
        role: 'assistant',
        content: [
          { type: 'output_text', text: 'fixture reply', annotations: [] },
        ],
      }

      response.writeHead(200, { 'Content-Type': 'text/event-stream' })

      for (const event of [
        { type: 'response.created', response: { id } },
        { type: 'response.output_item.done', output_index: 0, item: message },
        {
          type: 'response.completed',
          response: {
            id,
            output: [message],
            usage: {
              input_tokens: 1,
              output_tokens: 1,
              total_tokens: 2,
              input_tokens_details: { cached_tokens: 0 },
              output_tokens_details: { reasoning_tokens: 0 },
            },
          },
        },
      ]) {
        response.write('data: ' + JSON.stringify(event) + '\n\n')
      }

      response.end()
    })

    context.after(async () => {
      upstream.closeAllConnections()

      upstream.close()

      await resources.stopCli?.()

      await rm(home, { recursive: true, force: true, maxRetries: 5 })
    })

    upstream.listen(0, '127.0.0.1')

    await once(upstream, 'listening')
    const address = upstream.address()

    assert.ok(address && typeof address !== 'string')

    await writeFile(
      join(home, 'config.toml'),
      [
        'model = "gpt-5.4"',
        'model_provider = "fixture"',
        'check_for_update_on_startup = false',
        '[analytics]',
        'enabled = false',
        '[model_providers.fixture]',
        'name = "Only localhost fixture"',
        'base_url = "http://127.0.0.1:' + address.port + '/v1"',
        'wire_api = "responses"',
        'requires_openai_auth = false',
        'request_max_retries = 0',
        'stream_max_retries = 0',
      ].join('\n'),
    )
    const child = spawn(
      resolveCodexBinary(),
      [
        '--config',
        'thread_unload_delay_secs=0',
        'app-server',
        '--listen',
        'stdio://',
      ],
      {
        cwd: home,
        env: {
          ...process.env,
          CODEX_HOME: home,
          OPENAI_BASE_URL: '',
          NO_PROXY: '127.0.0.1,localhost',
        },
        windowsHide: true,
        stdio: 'pipe',
      },
    )
    const closed = once(child, 'close')
    const rpc = new CodexRpcClient()
    const lines = new JsonLineBuffer((line) => rpc.handleLine(line))

    resources.stopCli = async () => {
      rpc.dispose()

      child.kill()

      await closed.catch(() => {})
    }

    rpc.attachInput(child.stdin)

    child.stdout.setEncoding('utf8').on('data', (line) => lines.push(line))

    child.stderr.resume()

    const adapter = new CodexAdapter(rpc)

    await adapter.initialize()

    const first = 'PROMPT_SWITCH_MARKER_ALPHA'
    const second = 'PROMPT_SWITCH_MARKER_BETA'
    const initial = 'PROMPT_SWITCH_MARKER_INITIAL'
    const thread = (await adapter.startThread(home, initial)).thread

    /** 发送问题并等真实 app-server 完成当前轮次。
     * @param question 用户实际输入。
     * @param instructions 本轮选择的提示词正文。
     */
    async function ask(question: string, instructions: string) {
      const done = new Promise<{ turn: { status: string } }>((resolve) => {
        /** 等当前会话的完成通知，过滤其它消息。
         * @param method app-server 通知名称。
         * @param payload 通知的线程标识及状态。
         */
        function receive(
          method: string,
          payload: { threadId?: string; turn: { status: string } },
        ) {
          if (method === 'turn/completed' && payload.threadId === thread.id) {
            rpc.off('notification', receive)

            resolve(payload)
          }
        }

        rpc.on('notification', receive)
      })

      await submitTurn(
        adapter,
        thread.id,
        question,
        undefined,
        undefined,
        [],
        [],
        false,
        'full',
        instructions,
      )

      assert.equal((await done).turn.status, 'completed')
    }

    await adapter.resumeThread(thread.id, home, first)

    await ask('Question one only', first)

    await adapter.resumeThread(thread.id, home, second)

    await ask('Question two only', second)

    await adapter.resumeThread(thread.id, home, first)

    await ask('Question three only', first)

    assert.equal(requests.length, 3)

    await rpc.request('thread/unsubscribe', { threadId: thread.id })

    for (let attempt = 0; attempt < 30; attempt++) {
      const { data } = await rpc.request<{ data: string[] }>(
        'thread/loaded/list',
      )

      if (!data.includes(thread.id)) {
        break
      }

      await delay(50)
    }

    const loaded = await rpc.request<{ data: string[] }>('thread/loaded/list')

    assert.ok(!loaded.data.includes(thread.id))

    const newest = await adapter.readThread(thread.id, false, 1)

    assert.equal(newest.thread.turns?.length, 1)

    assert.ok(newest.historyCursor)

    assert.match(
      JSON.stringify(newest.thread.turns),
      new RegExp('Question three only'),
    )

    const previous = await adapter.readOlderHistory(
      thread.id,
      newest.historyCursor,
      1,
    )

    assert.equal(previous.thread.turns?.length, 1)

    assert.match(
      JSON.stringify(previous.thread.turns),
      new RegExp('Question two only'),
    )

    const subscribed = await adapter.resumeThread(
      thread.id,
      home,
      first,
      false,
      'full',
      newest,
    )

    assert.deepEqual(subscribed.thread.turns, newest.thread.turns)

    for (const [index, active, previous, question] of [
      [0, first, initial, 'Question one only'],
      [1, second, first, 'Question two only'],
      [2, first, second, 'Question three only'],
    ] as const) {
      const next = requests[index].input as {
        role?: string
        content?: { text?: string }[]
      }[]
      const developer = next
        .filter(({ role }) => role === 'developer')
        .flatMap(({ content }) => content?.map(({ text }) => text ?? '') ?? [])
        .filter((text) => text.includes('本轮以此处的 CodeR 提示词为准'))

      assert.ok(developer.at(-1)?.includes(active))

      assert.ok(!developer.at(-1)?.includes(previous))

      assert.equal(
        next.filter(({ role }) => role === 'user').at(-1)?.content?.[0].text,
        question,
      )
    }
  },
)
