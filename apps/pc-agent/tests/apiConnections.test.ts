import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RemoteCliConnection } from '../src/websocket/RemoteCliConnection'
import { ProviderGateway } from '../src/websocket/ProviderGateway'
import type { AgentClient } from '../src/websocket/AgentGateway'
import { ProjectRegistry } from '../src/project/ProjectRegistry'
import { ApiConnectionStore } from '../src/api/ApiConnectionStore'
import { ApiConnections } from '../src/api/ApiConnections'
import { apiConnectionEnvironment } from '../src/api/environment'
import { discoverApiConnection, modelCliType } from '../src/api/discovery'
import { apiCliTypes } from '@coder/protocol/apiConnections'
import { knowledgeNoteAttachmentScope } from '@coder/protocol/attachments'
import {
  richTextFormatAction,
  richTextImageEditAction,
} from '@coder/protocol/richText'
import { mixedAnswerVersion } from '@coder/protocol/mixedAnswer'
import { presentConversationTurn } from '@coder/protocol/conversationMixedAnswer'
import type { RemoteConversation, RemoteTurn } from '@coder/protocol/remote'
import type {
  AssistantProgramTask,
  AssistantState,
} from '@coder/protocol/assistant'
import { generateApiImages } from '../src/api/imageGeneration'

const key = 'fixture-api-key-never-real'

test('未填写第三方 API 地址时直接报错，不发送 Key 或请求默认服务器', async () => {
  await assert.rejects(
    discoverApiConnection({ name: '自定义服务', apiKey: key }, async () => {
      assert.fail('缺少服务地址时不能发起请求')
    }),
    new RegExp('请填写 API 服务地址'),
  )
})

test('用户自配图片服务和模型，读取 Base64 及同源图片', async (context) => {
  const { root, store } = fixture(context)
  const service = new ApiConnections(
    { CODER_CONFIG_DIR: root },
    'fixture-token',
    8787,
    store,
  )

  context.after(() => service.close())
  const saved = await service.save({
    revision: 0,
    name: '生图',
    apiKey: key,
    model: 'gpt-image-custom',
    baseUrl: 'https://images.example.com/v1',
  })

  assert.equal(saved.connections[0].baseUrl, 'https://images.example.com/v1')

  assert.deepEqual(service.providers(), [])

  assert.ok(!JSON.stringify(saved).includes(key))
  const image = Buffer.from([255, 216, 255, 217])
  const cdn = 'https://images.example.com/generated.jpg'
  const pictures = await generateApiImages(
    {
      apiKey: key,
      baseUrl: 'https://images.example.com/v1',
      model: 'gpt-image-custom',
    },
    '山间日出',
    2,
    async (input, init) => {
      if (String(input) === cdn) {
        assert.equal(init?.headers, undefined)

        return new Response(image)
      }

      assert.equal(
        String(input),
        'https://images.example.com/v1/images/generations',
      )

      assert.equal(
        new Headers(init?.headers).get('Authorization'),
        'Bearer ' + key,
      )

      assert.deepEqual(JSON.parse(String(init?.body)), {
        model: 'gpt-image-custom',
        prompt: '山间日出',
        n: 2,
      })

      return Response.json({
        data: [{ b64_json: image.toString('base64') }, { url: cdn }],
      })
    },
  )

  assert.deepEqual(pictures, [image, image])

  const edits = await generateApiImages(
    {
      apiKey: key,
      baseUrl: 'https://images.example.com/v1',
      model: 'gpt-image-custom',
    },
    '保留构图，生成两张新图',
    2,
    async (input, init) => {
      assert.equal(String(input), 'https://images.example.com/v1/images/edits')

      assert.equal(new Headers(init?.headers).get('Content-Type'), null)

      assert.ok(init?.body instanceof FormData)

      assert.equal(init.body.get('n'), '2')

      assert.equal(init.body.get('prompt'), '保留构图，生成两张新图')
      const reference = init.body.get('image')

      assert.ok(reference instanceof Blob)

      assert.equal(reference.type, 'image/jpeg')

      assert.deepEqual(Buffer.from(await reference.arrayBuffer()), image)

      return Response.json({
        data: [
          { b64_json: image.toString('base64') },
          { b64_json: image.toString('base64') },
        ],
      })
    },
    { bytes: image, mime: 'image/jpeg' },
  )

  assert.deepEqual(edits, [image, image])

  await assert.rejects(
    generateApiImages(
      {
        apiKey: key,
        baseUrl: 'https://images.example.com/v1',
        model: 'gpt-image-custom',
      },
      '山间日出',
      1,
      async () =>
        Response.json({ data: [{ url: 'https://localhost/private' }] }),
    ),
    new RegExp('无法验证的图片地址'),
  )
})

test('富文本使用所选多模态接入生图，并校验参考图和结果的归属', async (context) => {
  const { root, store } = fixture(context)
  const token = 'fixture-token'
  const { id: modelId } = store.save({
    revision: 0,
    name: '富文本 Gemini',
    type: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-image-fixture',
    apiKey: key,
  })
  const api = new ApiConnections({ CODER_CONFIG_DIR: root }, token, 8787, store)
  const gateway = new ProviderGateway(
    0,
    token,
    'codex',
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    api,
  )
  const local = async () => assert.fail('图片操作不应调用会话 CLI')

  gateway.enableWorkspace(
    new ProjectRegistry([]),
    join(root, 'workspace'),
    local,
  )

  await gateway.ready()

  context.after(() => gateway.close())
  const owner: AgentClient = {
    authenticated: true,
    socket: Object.assign(new EventEmitter(), {
      readyState: 1,
    }) as AgentClient['socket'],
    threads: new Set(),
    alive: true,
  }
  const other = {
    ...owner,
    socket: new EventEmitter() as AgentClient['socket'],
  }
  const call = (
    client: AgentClient,
    action: string,
    payload: Record<string, unknown>,
  ) =>
    gateway.handle(
      { version: 1, type: 'request', action, payload },
      client,
      local,
    )
  const projectId = knowledgeNoteAttachmentScope
  const mime = 'image/jpeg'
  const bytes = Buffer.from([255, 216, 255, 217])
  const data = bytes.toString('base64')
  const requests: unknown[] = []
  const html =
    '<p>正文</p><p><img data-note-generate="一张配图" data-note-count="1"></p>'
  let returnImage = true
  let generationGate: Promise<void> | undefined
  const legacy = context.mock.method(api, 'generateImages', () =>
    assert.fail('富文本不应调用专用生图接入'),
  )

  context.mock.method(
    globalThis,
    'fetch',
    async (url: Parameters<typeof fetch>[0], options?: RequestInit) => {
      assert.equal(
        String(url),
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-image-fixture:generateContent',
      )

    assert.equal(new Headers(options?.headers).get('x-goog-api-key'), key)
    const body = JSON.parse(String(options?.body))

    if (!body.generationConfig.responseModalities) {
      assert.match(body.contents[0].parts[0].text, new RegExp('正文'))

      return Response.json({
        candidates: [{ content: { parts: [{ text: html }] } }],
      })
    }

    requests.push(body)

      await generationGate

      const parts = returnImage
        ? [{ inlineData: { mimeType: mime, data } }]
        : [{ text: '没有图片' }]

    return Response.json({
      candidates: [{ content: { parts } }],
    })
  })
  const formatted = (await call(owner, richTextFormatAction, {
    modelId,
    html: '<p>正文</p>',
    imageEditing: true,
    requirements: '创建一张配图',
  })) as { html: string; imageModelId: string }

  assert.deepEqual(formatted, {
    html,
    imageModelId: `${modelId}:gemini-image-fixture`,
  })
  const create = {
    modelId: formatted.imageModelId,
    prompt: '一张配图',
    count: 1,
  }

  await assert.rejects(
    call(owner, richTextImageEditAction, { ...create, modelId: undefined }),
    new RegExp('所选生图模型不可用'),
  )

  await assert.rejects(
    call(owner, richTextImageEditAction, {
      ...create,
      modelId: `${modelId}:unlisted-model`,
    }),
    new RegExp('所选生图模型不可用'),
  )

  assert.equal(requests.length, 0)
  const created = (await call(owner, richTextImageEditAction, create)) as {
    id: string
  }[]

  assert.equal(created.length, 1)

  assert.deepEqual(requests.shift(), {
    contents: [{ role: 'user', parts: [{ text: create.prompt }] }],
    generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
  })

  await call(owner, 'attachment.cancel', { projectId, id: created[0].id })

  returnImage = false

  await assert.rejects(
    call(owner, richTextImageEditAction, create),
    new RegExp('没有返回图片'),
  )

  assert.equal(requests.length, 1)

  requests.length = 0

  returnImage = true

  const { id } = (await call(owner, 'attachment.begin', {
    projectId,
    name: '原图.jpg',
    mime,
    size: bytes.length,
  })) as { id: string }

  await call(owner, 'attachment.chunk', {
    projectId,
    id,
    offset: 0,
    data: bytes.toString('base64'),
  })

  await call(owner, 'attachment.finish', { projectId, id })
  const request = {
    modelId: formatted.imageModelId,
    referenceId: id,
    prompt: '根据原图生成两张变体',
    count: 2,
  }

  await assert.rejects(
    call(other, richTextImageEditAction, request),
    new RegExp('附件已失效'),
  )

  const generated = (await call(owner, richTextImageEditAction, request)) as {
    id: string
  }[]

  assert.equal(generated.length, 2)

  assert.equal(requests.length, 2)

  for (const body of requests) {
    assert.deepEqual(body, {
      contents: [
        {
          role: 'user',
          parts: [
            { text: request.prompt },
            { inlineData: { mimeType: mime, data } },
          ],
        },
      ],
      generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
    })
  }

  assert.equal(legacy.mock.callCount(), 0)

  for (const file of generated) {
    const read = { projectId, id: file.id, offset: 0 }

    await assert.rejects(
      call(other, 'attachment.read', read),
      new RegExp('附件已失效'),
    )
    const result = (await call(owner, 'attachment.read', read)) as {
      data: string
      offset: number
    }

    assert.equal(result.data, bytes.toString('base64'))

    assert.equal(result.offset, bytes.length)

    await call(owner, 'attachment.cancel', read)
  }

  for (const kind of ['note', 'source'] as const) {
    const target = (await call(
      owner,
      kind === 'note' ? 'knowledge.createNote' : 'knowledge.import',
      kind === 'note'
        ? { category: 'knowledge', title: '背景生图笔记', markdown: '旧正文' }
        : {
            type: 'document',
            title: '背景生图资料',
            date: '2026-12-25',
            text: '旧正文',
            daily: false,
          },
    )) as { id: string }
    let release!: () => void

    generationGate = new Promise<void>((resolve) => {
      release = resolve
    })
    const request = {
      requestId: 'generate-' + kind,
      kind: 'richText.images',
      target: { kind, id: target.id },
      model: { id: modelId, effort: '' },
      jobs: [{ index: 2, count: 1, prompt: '配图' }],
    }
    const create = (await call(
      owner,
      'assistant.task.create',
      request,
    )) as AssistantProgramTask

    assert.equal(create.status, 'running')

    assert.deepEqual(
      await call(other, 'assistant.task.read', { target: request.target }),
      create,
    )

    assert.equal(
      await call(other, 'assistant.task.read', {
        target: { ...request.target, kind: kind === 'note' ? 'source' : 'note' },
      }),
      null,
    )

    await assert.rejects(
      call(other, 'assistant.task.create', {
        ...request,
        requestId: 'duplicate-' + kind,
      }),
      new RegExp('正在处理生图任务'),
    )

    assert.equal(
      (
        (await call(other, 'assistant.state', {
          session: create.session,
        })) as AssistantState
      ).activeSessions?.some(({ id }) => id === create.session),
      true,
    )

    assert.deepEqual(
      await call(owner, 'assistant.task.create', request),
      create,
    )

    await assert.rejects(
      call(owner, 'assistant.task.create', {
        ...request,
        jobs: [{ index: 2, count: 1, prompt: '另一张图' }],
      }),
      new RegExp('编号已被使用'),
    )

    owner.socket.emit('close')

    release()

    let completed = create

    for (let index = 0; index < 30 && completed.status === 'running'; index++) {
      await settle()

      completed = (await call(other, 'assistant.task.read', {
        id: create.id,
      })) as AssistantProgramTask
    }

    assert.equal(completed.status, 'completed', completed.error)

    assert.equal(
      await call(other, 'assistant.task.read', { target: request.target }),
      null,
    )
    const generated = completed.result!.images[2][0]
    const read = kind === 'note' ? 'knowledge.document' : 'knowledge.source'
    const edit = kind === 'note' ? 'knowledge.editNote' : 'knowledge.editSource'
    const stale =
      kind === 'note'
        ? { title: '同时修改的笔记', markdown: '后来更新的正文' }
        : {
            title: '同时修改的资料',
            text: '后来更新的正文',
            type: 'document',
            date: '2026-12-25',
            daily: false,
          }

    await call(other, edit, {
      ...target,
      ...stale,
      keepImages: [],
      knownImages: [],
    })
    const saved = (await call(other, read, target)) as {
      text?: string
      markdown?: string
      images: { id: string }[]
    }

    assert.match(
      saved.markdown ?? saved.text ?? '',
      new RegExp('后来更新的正文'),
    )

    assert.ok((saved.markdown ?? saved.text)?.includes('./' + generated.id))

    assert.deepEqual(
      saved.images.map(({ id }) => id),
      [generated.id],
    )

    assert.deepEqual(
      await call(
        other,
        kind === 'note' ? 'knowledge.noteImage' : 'knowledge.sourceImage',
        { ...target, imageId: generated.id },
      ),
      { data },
    )

    await call(other, edit, {
      ...target,
      ...stale,
      keepImages: [],
      knownImages: [generated.id],
    })
    const withoutImage = (await call(other, read, target)) as {
      images?: unknown[]
    }

    assert.equal(withoutImage.images?.length ?? 0, 0)
  }
})

test('富文本生图沿用所选接入的 Responses 或聊天协议', async (context) => {
  const { root, store } = fixture(context)
  const api = new ApiConnections(
    { CODER_CONFIG_DIR: root },
    'fixture-token',
    8787,
    store,
  )

  context.after(() => api.close())
  const { id: responses } = store.save({
    revision: 0,
    name: 'Responses 模型',
    type: 'codex',
    baseUrl: 'https://responses.example/v1',
    model: 'gpt-default',
    apiKey: key,
  })
  const { id: chat } = store.save({
    revision: 1,
    name: '聊天模型',
    type: 'grok',
    baseUrl: 'https://chat.example/v1',
    model: 'grok-image-fixture',
    apiKey: key,
  })
  const bytes = Buffer.from([255, 216, 255, 217])
  const data = bytes.toString('base64')
  const imageUrl = `data:image/jpeg;base64,${data}`
  const signal = new AbortController()
  const fetch = context.mock.method(
    globalThis,
    'fetch',
    async (url, options) => {
      assert.equal(
        new Headers(options?.headers).get('Authorization'),
        'Bearer ' + key,
      )

      assert.equal(options?.redirect, 'error')
      const body = JSON.parse(String(options?.body))

      if (String(url) === 'https://responses.example/v1/responses') {
        assert.deepEqual(body, {
          model: 'gpt-alternate',
          input: [
            {
              role: 'user',
              content: [
                { type: 'input_text', text: '参考图' },
                { type: 'input_image', image_url: imageUrl },
              ],
            },
          ],
          tools: [{ type: 'image_generation' }],
          tool_choice: { type: 'image_generation' },
          store: false,
        })

        return Response.json({
          output: [{ type: 'image_generation_call', result: data }],
        })
      }

      assert.equal(String(url), 'https://chat.example/v1/chat/completions')

      assert.deepEqual(body, {
        model: 'grok-image-fixture',
        modalities: ['text', 'image'],
        messages: [{ role: 'user', content: '新图' }],
      })

      return Response.json({
        choices: [{ message: { images: [{ image_url: { url: imageUrl } }] } }],
      })
    },
  )

  assert.deepEqual(
    await api.generateEditorImages(
      `${responses}:gpt-alternate`,
      '参考图',
      1,
      { bytes, mime: 'image/jpeg' },
      signal.signal,
    ),
    [bytes],
  )

  assert.deepEqual(
    await api.generateEditorImages(
      `${chat}:grok-image-fixture`,
      '新图',
      1,
      undefined,
      signal.signal,
    ),
    [bytes],
  )

  signal.abort(new Error('连接已关闭'))

  await assert.rejects(
    api.generateEditorImages(
      `${chat}:grok-image-fixture`,
      '新图',
      1,
      undefined,
      signal.signal,
    ),
    new RegExp('连接已关闭'),
  )

  assert.equal(fetch.mock.callCount(), 2)
})

/** 创建不接触真实密钥、CLI 或业务数据的临时存储。
 * @param context 当前测试的清理生命周期。
 */
function fixture(context: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'coder-api-test-'))

  context.after(() => {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

    rmSync(root, { recursive: true, force: true })
  })

  return {
    root,
    store: new ApiConnectionStore(join(root, 'api-connections.json')),
  }
}

test('额度接口保存、重启恢复、旧客户端编辑保留以及清空回到默认接口', async (context) => {
  const { root, store } = fixture(context)
  const saved = store.save({
    revision: 0,
    name: '额度',
    type: 'deepseek',
    baseUrl: 'https://example.com',
    model: 'deepseek-test',
    apiKey: key,
    usageUrl: '/v1/usage',
  })

  assert.equal(saved.connections[0].usageUrl, '/v1/usage')

  assert.equal(
    new ApiConnectionStore(store.file).get(saved.id).usageUrl,
    '/v1/usage',
  )

  assert.equal(JSON.stringify(saved).includes(key), false)
  const service = new ApiConnections(
    { CODER_CONFIG_DIR: root },
    'fixture-token',
    8787,
    store,
  )

  context.after(() => service.close())

  await service.save({
    id: saved.id,
    revision: saved.revision,
    name: '重命名',
    apiKey: '',
  })

  assert.equal(store.get(saved.id).usageUrl, '/v1/usage')

  await service.save({
    id: saved.id,
    revision: store.list().revision,
    usageUrl: '',
    apiKey: '',
  })

  assert.equal(store.get(saved.id).usageUrl, undefined)

  assert.equal(
    new ApiConnectionStore(store.file).get(saved.id).usageUrl,
    undefined,
  )

  assert.equal(store.get(saved.id).apiKey, key)
})

test('非法额度地址在保存前拒绝，不改变旧配置或将密钥写入错误', (context) => {
  const { store } = fixture(context)
  const saved = store.save({
    revision: 0,
    name: '额度',
    type: 'deepseek',
    baseUrl: 'https://example.com',
    model: 'deepseek-test',
    apiKey: key,
  })

  for (const usageUrl of [
    null,
    123,
    {},
    'usage',
    '//other.example.com/v1/usage',
    'https://other.example.com/v1/usage',
    'http://example.com/v1/usage',
    '/v1/usage?key=' + key,
    '/v1/usage#key',
    'https://user:' + key + '@example.com/v1/usage',
    '/v1/usage\n',
    '/' + 'x'.repeat(2048),
  ]) {
    assert.throws(
      () =>
        store.save({
          ...store.get(saved.id),
          revision: saved.revision,
          usageUrl,
        }),
      (error: Error) =>
        error.message.includes('额度查询接口') && !error.message.includes(key),
    )

    assert.equal(store.list().revision, saved.revision)

    assert.equal(store.get(saved.id).usageUrl, undefined)
  }
})

test('使用用户填写的服务地址读取模型，并映射到对应 CLI', async () => {
  for (const [model, type] of [
    ['gpt-custom', 'codex'],
    ['deepseek-flash', 'deepseek'],
    ['grok-custom', 'grok'],
    ['claude-opus', 'claude'],
    ['gemini-test', 'gemini'],
  ]) {
    let calls = 0
    const result = await discoverApiConnection(
      { name: '测试', apiKey: key, baseUrl: 'https://api.example.com/v1' },
      async (url, options) => {
        calls++

        assert.equal(url, 'https://api.example.com/v1/models')

        assert.equal(
          (options?.headers as Record<string, string>).Authorization,
          'Bearer ' + key,
        )

        assert.equal(options?.redirect, 'error')

        return Response.json({ data: [{ id: model }] })
      },
    )

    assert.equal(calls, 1)

    assert.equal(result.type, type)

    assert.equal(result.model, model)

    assert.equal(result.baseUrl, 'https://api.example.com/v1')
  }

  assert.equal(modelCliType('unrelated-model'), undefined)
})

test('Gemini 使用官方模型目录和 API Key 请求头，跳过不支持生成的模型', async () => {
  const result = await discoverApiConnection(
    { type: 'gemini', apiKey: key },
    async (url, options) => {
      assert.equal(
        url,
        'https://generativelanguage.googleapis.com/v1beta/models',
      )

      assert.deepEqual(options?.headers, { 'x-goog-api-key': key })

      return Response.json({
        models: [
          {
            name: 'models/gemini-embedding',
            supportedGenerationMethods: ['embedContent'],
          },
          {
            name: 'models/gemini-test',
            supportedGenerationMethods: ['generateContent'],
          },
        ],
      })
    },
  )

  assert.equal(result.model, 'gemini-test')

  assert.equal(result.baseUrl, 'https://generativelanguage.googleapis.com')
})

test('自定义接入隔离配置和授权，原账号与连接配置保持独立', (context) => {
  const { root, store } = fixture(context)

  for (const type of apiCliTypes) {
    const saved = store.save({
      revision: store.list().revision,
      name: type,
      type,
      model: type + '-model',
      baseUrl: 'https://custom.example.com',
      apiKey: key,
    })
    const connection = store.get(saved.id)
    const env = apiConnectionEnvironment(
      connection,
      root,
      {
        AGENT_TOKEN: 'phone-token',
        OPENAI_API_KEY: 'old-openai-key',
        DEEPCODE_API_KEY: 'old-deepseek-key',
        DEEPCODE_BASE_URL: 'https://old.example.com',
        GEMINI_API_KEY: 'old-gemini-key',
        GOOGLE_API_KEY: 'old-google-key',
        GOOGLE_GENAI_USE_VERTEXAI: 'true',
        GOOGLE_GEMINI_BASE_URL: 'https://old.example.com',
        RELAY_URL: 'wss://private.example.com',
        CODER_HOST_PROXY: 'http://host.docker.internal:7890',
        HTTP_PROXY: 'http://127.0.0.1:7890',
        https_proxy: 'http://127.0.0.1:7890',
        ALL_PROXY: 'socks5://127.0.0.1:7890',
        NODE_USE_ENV_PROXY: '1',
      },
      23456,
    )

    assert.equal(env.AGENT_TOKEN, 'phone-token')

    assert.equal(env.CODER_API_MODEL, type + '-model')

    assert.equal(env.CODER_API_CONNECTION_ID, saved.id)

    assert.equal(env.RELAY_URL, undefined)

    for (const proxy of [
      'CODER_HOST_PROXY',
      'HTTP_PROXY',
      'https_proxy',
      'ALL_PROXY',
      'NODE_USE_ENV_PROXY',
    ]) {
      assert.equal(env[proxy], undefined)
    }

    assert.equal(env.NO_PROXY, '*,127.0.0.1,localhost,::1')

    assert.equal(env.CODER_HISTORY_SYNC_SECONDS, '0')

    if (type !== 'deepseek') {
      assert.equal(env.DEEPCODE_API_KEY, undefined)
    }

    if (type === 'deepseek') {
      const config = JSON.parse(
        readFileSync(
          join(root, 'cli', saved.id, '.deepcode/settings.json'),
          'utf8',
        ),
      )

      assert.equal(config.env.API_KEY, key)

      assert.equal(config.env.BASE_URL, 'https://custom.example.com')

      assert.equal(env.DEEPCODE_AGENT_PORT, '23456')

      assert.equal(env.DEEPCODE_API_KEY, key)
    } else if (type === 'gemini') {
      assert.equal(env.GEMINI_AGENT_CLI_HOME, join(root, 'cli', saved.id))

      assert.equal(env.GEMINI_AGENT_HOME, join(root, 'agent', saved.id))

      assert.equal(env.GEMINI_API_KEY, key)

      assert.equal(env.GOOGLE_GEMINI_BASE_URL, 'https://custom.example.com')

      assert.equal(env.GOOGLE_GENAI_API_VERSION, 'v1beta')

      assert.equal(env.GOOGLE_API_KEY, undefined)

      assert.equal(env.GOOGLE_GENAI_USE_VERTEXAI, undefined)

      assert.equal(env.GEMINI_AGENT_AUTH_METHOD, 'gemini-api-key')
    } else if (type === 'claude') {
      assert.equal(env.ANTHROPIC_AUTH_TOKEN, key)

      assert.equal(env.ANTHROPIC_BASE_URL, 'https://custom.example.com')

      assert.equal(env.CLAUDE_AGENT_CONFIG_DIR, join(root, 'cli', saved.id))
    } else if (type === 'grok') {
      assert.equal(env.XAI_API_KEY, key)
      const config = readFileSync(
        join(root, 'cli', saved.id, '.grok/config.toml'),
        'utf8',
      )

      assert.match(config, new RegExp('api_backend = "chat_completions"'))

      assert.match(config, new RegExp('env_key = "XAI_API_KEY"'))

      assert.equal(config.includes(key), false)
    } else {
      assert.equal(env.OPENAI_API_KEY, key)
      const config = readFileSync(
        join(root, 'cli', saved.id, 'config.toml'),
        'utf8',
      )

      assert.match(config, new RegExp('wire_api = "responses"'))

      assert.match(
        config.split('[model_providers.custom_api]')[0],
        new RegExp('^model_post_turn_compact_threshold_percent = 90$', 'm'),
      )

      assert.match(config, new RegExp('approval_policy = "never"'))

      assert.match(config, new RegExp('sandbox_mode = "danger-full-access"'))

      assert.equal(config.includes(key), false)
    }
  }
})

test('自动识别后保存，Key 变更不需要重新输入其他参数', async (context) => {
  const { root, store } = fixture(context)

  context.mock.method(globalThis, 'fetch', async () =>
    Response.json({ data: [{ id: 'gpt-custom' }] }),
  )
  const service = new ApiConnections(
    { CODER_CONFIG_DIR: root },
    'phone-token',
    8787,
    store,
  )

  context.after(() => service.close())
  const first = await service.save({
    revision: 0,
    name: 'Opus',
    apiKey: key,
    baseUrl: 'https://api.example.com/v1',
  })

  assert.equal(first.connections[0].type, 'codex')

  assert.equal(first.connections[0].baseUrl, 'https://api.example.com/v1')

  await service.save({
    revision: first.revision,
    id: first.id,
    name: 'Opus 2',
    apiKey: '',
  })

  assert.equal(store.get(first.id).apiKey, key)

  await service.remove({ id: first.id, revision: store.list().revision })

  assert.equal(service.providers().length, 0)
})

for (const type of ['deepseek', 'claude'] as const) {
  test(
    type +
      ' 复用已有真实子服务与 CLI 协议，模型和会话隔离，空闲改 Key 后可重启',
    { timeout: 30000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'coder-api-worker-'))
      const store = new ApiConnectionStore(join(root, 'api-connections.json'))
      const projects = join(root, 'projects.json')
      const claudeLog = join(root, 'claude-frames.jsonl')

      writeFileSync(
        projects,
        JSON.stringify([
          { id: 'fixture-project', name: 'Fixture', path: root },
        ]),
      )
      const saved = store.save({
        revision: 0,
        name: type,
        type,
        baseUrl: 'https://example.com',
        model: type + '-api-model',
        apiKey: key,
      })
      const environment: NodeJS.ProcessEnv = {
        ...process.env,
        CODER_CONFIG_DIR: root,
        DEEPCODE_BIN: fileURLToPath(
          new URL('./fixtures/deepcode-cli.mjs', import.meta.url),
        ),
        DEEPCODE_PROJECTS_FILE: projects,
        CLAUDE_PROJECTS_FILE: projects,
        CLAUDE_FIXTURE_LOG: claudeLog,
      }

      if (type === 'deepseek') {
        const binaryKey = 'DEEPCODE_BIN'

        writeFileSync(
          join(root, 'agent.' + type + '.env'),
          binaryKey +
            '=' +
            JSON.stringify(environment[binaryKey]) +
            '\n' +
            (type === 'deepseek'
              ? 'DEEPCODE_API_KEY=old-profile-key\nDEEPCODE_BASE_URL=https://old.example.com\nDEEPCODE_MODEL=old-profile-model\n'
              : 'KIMI_API_KEY=old-profile-key\nKIMI_BASE_URL=https://old.example.com\n'),
        )

        delete environment[binaryKey]
      }

      if (type === 'claude') {
        const binary = fileURLToPath(
          new URL('./fixtures/claude-cli.mjs', import.meta.url),
        )

        writeFileSync(
          join(root, 'agent.claude.env'),
          'CLAUDE_BIN=' + JSON.stringify(binary.replaceAll('\\', '/')) + '\n',
        )
      }

      const service = new ApiConnections(
        environment,
        'fixture-token',
        8787,
        store,
      )
      const gateway = new ProviderGateway(
        0,
        'fixture-token',
        'codex',
        {},
        undefined,
        undefined,
        undefined,
        undefined,
        service,
      )

      gateway.listen((message, client) =>
        gateway.handle(message, client, async () => ({
          online: true,
          capabilities: [],
        })),
      )

      await gateway.ready()
      let remote: RemoteCliConnection | undefined

      try {
        const [url, second] = await Promise.all([
          service.ensure(saved.id),
          service.ensure(saved.id),
        ])

        assert.equal(url, second)

        remote = new RemoteCliConnection(
          'ws://127.0.0.1:' + gateway.port,
          'fixture-token',
          saved.id,
        )

        await remote.open()
        const deadline = Date.now() + 10000
        let status: { online?: boolean; apiBusy?: boolean; message?: string }
        do {
          status = (await remote.request('device.status', {})) as typeof status

          if (status.online) {
            break
          }

          await new Promise((resolve) => setTimeout(resolve, 30))
        } while (Date.now() < deadline)

        assert.equal(status.online, true, status.message)

        assert.equal(status.apiBusy, false)
        const models = (await remote.request('model.list', {})) as {
          id: string
          isDefault: boolean
        }[]

        assert.deepEqual(
          models.map((model) => model.id),
          [type + '-api-model'],
        )

        assert.equal(models[0].isDefault, true)

        const catalog = (await remote.request('device.modelCatalog', {})) as {
          provider: string
          models: { id: string }[]
        }[]

        assert.deepEqual(
          catalog
            .find((entry) => entry.provider === saved.id)
            ?.models.map((model) => model.id),
          [type + '-api-model'],
          '模型目录保留自定义接入标识，不与同类型内置 CLI 混淆',
        )

        assert.equal(JSON.stringify(catalog).includes(key), false)

        let finish!: () => void
        const request = service.run(
          saved.id,
          () =>
            new Promise<void>((resolve) => {
              finish = resolve
            }),
        )

        await assert.rejects(
          service.remove({ id: saved.id, revision: store.list().revision }),
          new RegExp('正在处理'),
        )

        finish()

        await request

        const thread = (await remote.request('thread.start', {
          projectId: 'fixture-project',
        })) as { id: string }
        const scope = { projectId: 'fixture-project', threadId: thread.id }

        if (type === 'claude') {
          const prompt = '分析项目并用组件列出模块'
          const mixed = (await remote.request('turn.start', {
            ...scope,
            text: prompt,
            model: type + '-api-model',
            presentationVersion: mixedAnswerVersion,
            conciseAnswer: true,
          })) as RemoteTurn
          const mixedDeadline = Date.now() + 5000
          let completed: RemoteTurn | undefined

          do {
            const response = (await remote.request('thread.read', scope)) as {
              thread: RemoteConversation
            }

            completed = response.thread.turns.find(({ id }) => id === mixed.id)

            if (completed?.status === 'completed') {
              break
            }

            await new Promise((resolve) => setTimeout(resolve, 30))
          } while (Date.now() < mixedDeadline)

          assert.equal(completed?.status, 'completed')

          assert.match(
            readFileSync(claudeLog, 'utf8'),
            new RegExp('"promptContent".*讲得更简单、更简洁', 'u'),
          )
          const items = presentConversationTurn(completed!).items

          assert.equal(
            items.find(({ type }) => type === 'userMessage')?.text,
            prompt,
          )

          assert.ok(
            items
              .find(({ type }) => type === 'agentMessage')
              ?.presentation?.sections[0].blocks.some(
                ({ type }) => type === 'list',
              ),
          )
        }

        const turn = (await remote.request('turn.start', {
          ...scope,
          text: type === 'deepseek' ? 'WAIT' : 'HOLD',
          model: type + '-api-model',
          effort: '',
          fast: false,
        })) as { id: string }

        await assert.rejects(
          service.remove({ id: saved.id, revision: store.list().revision }),
          new RegExp('后台任务'),
        )

        await assert.rejects(
          remote.request('api.save', {
            id: saved.id,
            revision: store.list().revision,
            name: 'Busy edit',
            apiKey: '',
          }),
          new RegExp('后台任务'),
        )

        assert.equal(store.get(saved.id).name, type)

        assert.equal(store.get(saved.id).apiKey, key)

        await remote.request('turn.interrupt', { ...scope, turnId: turn.id })

        const idleDeadline = Date.now() + 5000

        while (
          ((await remote.request('device.status', {})) as { apiBusy: boolean })
            .apiBusy &&
          Date.now() < idleDeadline
        ) {
          await new Promise((resolve) => setTimeout(resolve, 30))
        }

        assert.equal(
          ((await remote.request('device.status', {})) as { apiBusy: boolean })
            .apiBusy,
          false,
        )

        await remote.request('api.save', {
          id: saved.id,
          revision: store.list().revision,
          name: 'Renamed',
          apiKey: '',
          model: type + '-updated-model',
        })

        assert.equal(store.get(saved.id).apiKey, key)

        assert.equal(store.get(saved.id).name, 'Renamed')

        const restartedDeadline = Date.now() + 10000

        do {
          status = (await remote.request('device.status', {})) as typeof status

          if (status.online) {
            break
          }

          await new Promise((resolve) => setTimeout(resolve, 30))
        } while (Date.now() < restartedDeadline)

        assert.equal(status.online, true, status.message)

        assert.deepEqual(
          ((await remote.request('model.list', {})) as { id: string }[]).map(
            (model) => model.id,
          ),
          [type + '-updated-model'],
          '保存当前接入后同一连接使用新服务和模型',
        )

        const resumed = (await remote.request('thread.resume', scope)) as {
          thread: { id: string }
        }

        assert.equal(resumed.thread.id, thread.id, '更新配置后仍能恢复原会话')
      } finally {
        remote?.close()

        gateway.close()

        service.close()

        await service.waitForExit()

        assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

        rmSync(root, { recursive: true, force: true })
      }
    },
  )
}
