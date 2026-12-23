import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apiConnectionEnvironment } from '../src/api/environment'
import { startLocalChatBridge } from '../src/api/localChatBridge'
import { readLocalModelCatalog } from '../src/api/localModels'
import { resolveCodexBinary } from '../src/config/codex'
import { CodexRpcClient } from '../src/codex/CodexRpcClient'
import { JsonLineBuffer } from '../src/codex/JsonLineBuffer'
import { conversationMixedInstruction } from '../src/services/MixedAnswers'
import { codexKnowledgeContext } from '../src/codex/CodexUserMessage'
import { conversationAnswer } from '@coder/protocol/conversationMixedAnswer'
import { PluginHarness } from '../../../packages/plugin-harness/src/PluginHarness'
import { pluginArguments } from '../../../packages/plugin-harness/src/cli'

test(
  '真实 Ollama 通过正式接入配置与 Codex app-server 完成对话',
  { skip: !process.env.OLLAMA_TEST_BASE_URL, timeout: 480000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'coder-ollama-'))
    const testWeb = process.env.OLLAMA_TEST_WEB === '1'
    const testMixed = process.env.OLLAMA_TEST_MIXED === '1'
    const question = testWeb
      ? testMixed ? '获取今日新闻' : '查询今日沈阳市天气'
      : testMixed
        ? process.env.OLLAMA_TEST_QUESTION || '你好 你是什么模型 你能做什么呢'
        : '你好，只用一句中文回复，不调用工具。'
    const effort = process.env.OLLAMA_TEST_EFFORT
    const harness = new PluginHarness({
      directory: join(root, 'plugins'),
      changed: () => {},
      enqueue: async () => ({}),
    })

    t.after(() => harness.close())

    if (testWeb) {
      const archive = process.env.OLLAMA_TEST_WEB_ARCHIVE

      assert.ok(archive, '请设置 OLLAMA_TEST_WEB_ARCHIVE 为待导入的 ZIP')

      await harness.request('install', { archive })

      assert.equal(
        (await harness.list()).find((item) => item.manifest.id === 'web-search')
          ?.status,
        'disabled',
      )

      await harness.request('enable', { pluginId: 'web-search', enabled: true })
    }
    const connection = {
      id: ('api-' + 'e'.repeat(32)) as `api-${string}`,
      name: 'Ollama integration',
      type: 'codex' as const,
      kind: 'local' as const,
      localProtocol: 'chat_completions' as const,
      baseUrl: process.env.OLLAMA_TEST_BASE_URL!,
      model: process.env.OLLAMA_TEST_MODEL || 'qwen3.5:4b',
      apiKey: '',
      contextWindow: Number(process.env.OLLAMA_TEST_CONTEXT) || undefined,
    }
    const models = await readLocalModelCatalog(connection)
    const selected = models.find(({ id }) => id === connection.model)

    assert.ok(selected, 'Ollama 目录中找不到待测试的模型')

    const bridge = await startLocalChatBridge(connection, (error) => {
      t.diagnostic(String(error) + ' ' + String((error as Error).cause || ''))
    })
    const environment = apiConnectionEnvironment(
      { ...connection, baseUrl: bridge.baseUrl, apiKey: bridge.apiKey },
      root,
      process.env,
      0,
    )
    const child = spawn(
      resolveCodexBinary(),
      [
        ...(testWeb ? pluginArguments(root) : []),
        'app-server',
        '--listen',
        'stdio://',
      ],
      {
        cwd: tmpdir(),
        windowsHide: true,
        env: environment,
        stdio: 'pipe',
      },
    )
    const rpc = new CodexRpcClient()
    const lines = new JsonLineBuffer((line) => rpc.handleLine(line))
    let stderr = ''

    const closed = new Promise<void>((resolve) => child.once('exit', resolve))

    t.after(async () => {
      rpc.dispose()

      child.stdin.end()

      child.stdout.destroy()

      child.stderr.destroy()

      if (child.pid) {
        child.kill()

        await closed
      }

      bridge.close()

      await rm(root, { recursive: true, force: true, maxRetries: 5 })
    })

    rpc.attachInput(child.stdin)

    child.stdout.setEncoding('utf8')

    child.stdout.on('data', (chunk) => lines.push(chunk))

    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })

    await rpc.request('initialize', {
      clientInfo: { name: 'coder_test', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    })

    rpc.notify('initialized', {})

    const { thread } = await rpc.request<{ thread: { id: string } }>(
      'thread/start',
      {
        cwd: root,
        model: connection.model,
        sandbox: testWeb ? 'danger-full-access' : 'read-only',
        approvalPolicy: 'never',
        developerInstructions:
          'Answer greetings briefly. Do not use tools for greetings.',
      },
    )
    let answer = ''
    let thought = ''
    const webCalls: { tool: string; status: string; error?: unknown }[] = []
    const completed = new Promise<Record<string, unknown>>((resolve) => {
      rpc.on('notification', (method, params) => {
        if (params.threadId !== thread.id) {
          return
        }

        if (method === 'item/agentMessage/delta') {
          answer += params.delta
        }

        if (method === 'item/reasoning/summaryTextDelta') {
          thought += params.delta
        }

        if (
          method === 'item/completed' &&
          params.item?.type === 'mcpToolCall' &&
          params.item.server === 'coder_plugins' &&
          params.item.tool.startsWith('web-search__')
        ) {
          const { tool, status, error } = params.item

          webCalls.push({
            tool: tool.slice('web-search__'.length),
            status,
            error,
          })
        }

        if (method === 'turn/completed') {
          resolve(params.turn)
        }
      })

      t.signal.addEventListener(
        'abort',
        () => resolve({ status: 'timedOut' }),
        { once: true },
      )
    })

    await rpc.request('turn/start', {
      threadId: thread.id,
      ...(effort ? { effort } : {}),
      input: [
        {
          type: 'text',
          text: question + codexKnowledgeContext(
            testMixed ? conversationMixedInstruction() : undefined,
          ),
        },
      ],
    })
    const turn = await completed

    assert.equal(
      turn.status,
      'completed',
      JSON.stringify(turn) + stderr.slice(-2000),
    )

    assert.ok(answer.trim(), 'Ollama 未返回可显示的答复')

    if (testMixed) {
      const blocks = conversationAnswer(answer).presentation?.sections.flatMap(
        ({ blocks }) => blocks,
      )

      const expected = process.env.OLLAMA_TEST_COMPONENT || 'list'

      assert.ok(blocks?.some((block) =>
        block.type === expected &&
        (block.type !== 'list' && block.type !== 'steps' || block.items.length > 1),
      ), '本地模型未生成 ' + expected + ' 组件：' + answer)
    }

    if (testWeb) {
      t.diagnostic(JSON.stringify(webCalls))

      for (const tool of ['search_web', 'read_webpage']) {
        assert.ok(
          webCalls.some(
            (call) =>
              call.tool === tool && call.status === 'completed' && !call.error,
          ),
          '网页工具未完成：' + tool,
        )
      }

      assert.match(answer, new RegExp('https?:\\/\\/'))
    } else if (effort === 'off' || !selected.efforts.length) {
      assert.equal(thought.trim(), '', '预期直接回复，实际收到 Ollama 思考事件')
    } else {
      assert.ok(thought.trim(), 'Ollama 思考未转换为 Codex 流式事件')
    }

    t.diagnostic('Ollama 答复：' + answer)
  },
)
