import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ApiConnectionStore } from '../src/api/ApiConnectionStore'
import { KnowledgeModels } from '../src/services/KnowledgeModels'
import { formatRichText } from '../src/services/RichTextFormat'

test('uses all Codex account catalog models and sends text through the selected account', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-knowledge-catalog-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const store = new ApiConnectionStore(join(directory, 'connections.json'))
  const calls: unknown[][] = []
  const models = new KnowledgeModels(
    store,
    async (account, model, instructions, input, _env, effort) => {
      calls.push([account, model, instructions, input, effort])

      return '回答'
    },
  )
  const sol = {
    id: 'gpt-6.2-sol',
    name: 'GPT-6.2-Sol',
    isDefault: true,
    defaultEffort: 'medium',
    efforts: ['medium', 'high'],
  }
  const astra = {
    ...sol,
    id: 'gpt-6.2-astra',
    name: 'GPT-6.2-Astra',
    isDefault: false,
  }
  const catalog = await models.refresh(async () => [
    { provider: 'codex2', models: [sol, astra] },
    { provider: 'codex3', models: [sol] },
    { provider: 'claude', models: [sol], dormant: true },
  ])

  assert.deepEqual(
    catalog.map(({ id }) => id),
    [
      'cli:codex2:gpt-6.2-sol',
      'cli:codex2:gpt-6.2-astra',
      'cli:codex3:gpt-6.2-sol',
    ],
  )

  assert.deepEqual(catalog[1].efforts, ['medium', 'high'])

  assert.equal(
    await models.complete(catalog[1].id, '分析', '资料', 'high'),
    '回答',
  )

  await assert.rejects(
    models.complete(catalog[1].id, '分析', '资料', 'ultra'),
    new RegExp('不支持所选思考强度'),
  )

  assert.deepEqual(calls, [['codex2', 'gpt-6.2-astra', '分析', '资料', 'high']])

  const restarted = new KnowledgeModels(store, async (...args) => {
    calls.push(args.slice(0, 4) as string[])

    return '总结'
  })

  assert.equal(
    await restarted.complete(catalog[2].id, '总结', '当天资料'),
    '总结',
  )

  assert.deepEqual(calls.at(-1), ['codex3', 'gpt-6.2-sol', '总结', '当天资料'])
})

test('rich text passes whole-document editing guidance and appends a bounded user request', async () => {
  const calls: unknown[][] = []
  const models = {
    list: () => [{ id: 'configured', label: '测试模型', efforts: ['high'] }],
    complete: async (...args: unknown[]) => {
      calls.push(args)

      return '<p>归并后的正文</p>'
    },
  }
  const input = {
    modelId: 'configured',
    effort: 'high',
    html: '<p>速记的正文，稍后核对</p>',
  }
  const requirements = '按时间线组织，保留原句'

  assert.deepEqual(await formatRichText(models, { ...input, requirements }), {
    html: '<p>归并后的正文</p>',
  })
  const [model, instruction, body, effort] = calls[0]

  assert.equal(model, input.modelId)

  assert.equal(effort, input.effort)

  assert.match(
    String(instruction),
    new RegExp('通读整篇[\\s\\S]*语义归拢[\\s\\S]*直接纠正错别字'),
  )

  assert.ok(String(instruction).endsWith(requirements))

  assert.deepEqual(JSON.parse(String(body)), { html: input.html })

  await formatRichText(
    models,
    { ...input, agentId: 'prompt-notes', requirements },
    (id) => {
      assert.equal(id, 'prompt-notes')

      return '以工程笔记的阅读习惯组织内容'
    },
  )

  assert.match(
    String(calls[1][1]),
    new RegExp(
      'HTML 正文片段[\\s\\S]*按时间线组织[\\s\\S]*以工程笔记的阅读习惯组织内容',
    ),
  )

  await assert.rejects(
    formatRichText(models, { ...input, requirements: '字'.repeat(301) }),
    new RegExp('最多 300 字'),
  )

  assert.equal(calls.length, 2)
})

test('sends tool-free requests to configured API models, and keeps provider error bodies private', async (t) => {
  const requests: {
    url: string
    body: Record<string, unknown>
    authorized: boolean
  }[] = []
  const server = createServer(async (request, response) => {
    let text = ''

    for await (const chunk of request) {
      text += chunk
    }

    requests.push({
      url: request.url!,
      body: JSON.parse(text),
      authorized: request.headers.authorization === 'Bearer test-key',
    })

    response.setHeader('Content-Type', 'application/json')

    if (request.url === '/responses') {
      response.end(
        JSON.stringify({
          output: [
            { type: 'reasoning' },
            {
              type: 'message',
              content: [{ type: 'output_text', text: '响应接口结果' }],
            },
          ],
        }),
      )
    } else if (request.url === '/chat/completions') {
      response.end(
        JSON.stringify({ choices: [{ message: { content: '聊天接口结果' } }] }),
      )
    } else if (request.url === '/overflow/responses') {
      response.statusCode = 400

      response.end(
        JSON.stringify({
          error: {
            code: 'context_length_exceeded',
            message: 'test-key confidential body',
          },
        }),
      )
    } else if (request.url === '/empty/responses') {
      response.end(
        JSON.stringify({
          status: 'completed',
          output: [{ type: 'reasoning' }],
        }),
      )
    } else if (request.url === '/truncated/responses') {
      response.end(
        JSON.stringify({
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
        }),
      )
    } else if (request.url === '/service-error/responses') {
      response.end(
        JSON.stringify({
          base_resp: {
            status_code: 1008,
            status_msg: 'test-key confidential body',
          },
        }),
      )
    } else {
      response.statusCode = 403

      response.end(JSON.stringify({ ignored: 'test-key confidential body' }))
    }
  })

  server.listen(0, '127.0.0.1')

  await once(server, 'listening')
  const directory = mkdtempSync(join(tmpdir(), 'coder-knowledge-models-'))

  t.after(() => {
    server.close()

    rmSync(directory, { recursive: true, force: true })
  })
  const store = new ApiConnectionStore(join(directory, 'connections.json'))
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port
  const connection = {
    name: '模型',
    model: 'test-model',
    baseUrl: url,
    apiKey: 'test-key',
  }

  store.save({ ...connection, type: 'codex', revision: 0 })

  store.save({ ...connection, type: 'deepseek', revision: 1 })

  store.save({
    ...connection,
    type: 'deepseek',
    baseUrl: url + '/unavailable',
    revision: 2,
  })
  const [codex, deepseek, failed] = store.list().connections
  const models = new KnowledgeModels(store)

  await models.refresh(async () => [
    {
      provider: codex.id,
      models: [
        {
          id: codex.model,
          name: 'GPT 测试模型',
          isDefault: true,
          efforts: ['low', 'high'],
          defaultEffort: 'low',
          contextWindow: 475000,
        },
      ],
    },
  ])

  assert.equal(models.list().length, 3)

  assert.doesNotMatch(JSON.stringify(models.list()), new RegExp('test-key'))

  const assistantChoice = models
    .assistantModels()
    .find(({ defaultFor }) => defaultFor === codex.id)!

  assert.equal(assistantChoice.displayName, 'GPT 测试模型')

  assert.deepEqual(assistantChoice.efforts, ['low', 'high'])

  assert.equal(models.contextWindow(assistantChoice.id), 475000)

  assert.throws(
    () =>
      models.resolveAssistantModel({ id: assistantChoice.id, effort: 'max' }),
    new RegExp('不支持所选思考强度'),
  )
  const assistantSelection = models.resolveAssistantModel({
    id: assistantChoice.id,
    effort: 'high',
  })

  assert.equal(
    await models.executeAssistant(
      assistantSelection.id,
      '整理资料',
      '资料内容',
      assistantSelection.effort,
    ),
    '响应接口结果',
  )

  assert.equal(
    await models.complete(deepseek.id, '整理资料', '资料内容'),
    '聊天接口结果',
  )

  await assert.rejects(
    models.complete(failed.id, '整理资料', '资料内容'),
    new RegExp('HTTP 403'),
  )

  await assert.rejects(
    models.complete('unknown', '', ''),
    new RegExp('API 模型'),
  )

  assert.equal(requests[0].body.store, false)

  assert.equal(requests[0].body.input, '资料内容')

  assert.deepEqual(requests[0].body.reasoning, { effort: 'high' })

  assert.equal(
    requests.every(
      ({ authorized, body }) => authorized && !Object.hasOwn(body, 'tools'),
    ),
    true,
  )

  for (const [path, message] of [
    ['empty', new RegExp('未返回正文')],
    ['overflow', new RegExp('上下文不足')],
    ['truncated', new RegExp('输出长度上限')],
    ['service-error', new RegExp('服务代码 1008')],
  ] as const) {
    store.save({
      ...connection,
      type: 'codex',
      baseUrl: url + '/' + path,
      revision: store.list().revision,
    })
    const model = store
      .list()
      .connections.find(({ baseUrl }) => baseUrl === url + '/' + path)!

    await assert.rejects(
      models.complete(model.id, '整理资料', '资料内容'),
      (error: Error) => {
        assert.match(error.message, message)

        assert.doesNotMatch(
          error.message,
          new RegExp('test-key|confidential body'),
        )

        return true
      },
    )
  }
})
