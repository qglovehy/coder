import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KnowledgeModels } from '../src/services/KnowledgeModels'
import { completeWithKnowledgeNative } from '../src/services/KnowledgeNative'
import { ApiConnectionStore } from '../src/api/ApiConnectionStore'

test('统一目录包含已登录账号及所有接入类型，未登录和休眠来源不混入，原生模型按来源调用', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-all-models-'))

  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ApiConnectionStore(join(root, 'api.json'))

  for (const type of [
    'codex',
    'claude',
    'gemini',
    'grok',
    'deepseek',
  ] as const) {
    store.save({
      name: type,
      type,
      revision: store.list().revision,
      baseUrl: 'https://example.com/v1',
      model: 'custom-model',
      apiKey: 'fixture-key',
    })
  }
  const calls: unknown[][] = []
  const models = new KnowledgeModels(
    store,
    async () => 'codex',
    async (...args) => {
      calls.push(args)

      return '原生文本'
    },
  )
  const entry = {
    id: 'actual-model',
    name: '真实模型',
    isDefault: true,
    efforts: ['high'],
    defaultEffort: 'high',
  }
  const list = await models.refresh(async () => [
    { provider: 'claude', models: [entry], authentication: 'authenticated' },
    { provider: 'gemini', models: [entry], authentication: 'required' },
    { provider: 'grok', models: [entry], dormant: true },
    { provider: 'deepseek', models: [entry] },
  ])

  assert.equal(list.length, 7)

  assert.equal(
    await models.complete('cli:claude:actual-model', '整理', '笔记', 'high'),
    '原生文本',
  )

  assert.deepEqual(calls[0], ['claude', 'actual-model', '整理', '笔记', 'high'])

  assert.ok(list.some((entry) => entry.label.startsWith('gemini ·')))

  assert.ok(!list.some((entry) => entry.id.startsWith('cli:gemini:')))
})

test('笔记实际调用 Claude Messages、Gemini generateContent 和内置 DeepSeek，保持纯文本请求', async (t) => {
  const requests: { path: string; body: Record<string, unknown> }[] = []
  const server = createServer(async (req, res) => {
    let text = ''

    for await (const chunk of req) {
      text += chunk
    }

    requests.push({ path: req.url!, body: JSON.parse(text) })

    assert.equal(req.headers.authorization, 'Bearer fixture-key')

    res.setHeader('Content-Type', 'application/json')

    res.end(
      JSON.stringify(
        req.url?.endsWith('/messages')
          ? { content: [{ type: 'text', text: 'Claude 结果' }] }
          : req.url?.includes(':generateContent')
            ? {
                candidates: [{ content: { parts: [{ text: 'Gemini 结果' }] } }],
              }
            : { choices: [{ message: { content: 'DeepSeek 结果' } }] },
      ),
    )
  })

  server.listen(0, '127.0.0.1')

  await once(server, 'listening')
  const root = mkdtempSync(join(tmpdir(), 'coder-knowledge-api-types-'))
  const env = {
    key: process.env.DEEPCODE_API_KEY,
    url: process.env.DEEPCODE_BASE_URL,
  }

  t.after(() => {
    server.closeAllConnections()

    server.close()

    rmSync(root, { recursive: true, force: true })

    for (const [key, value] of Object.entries({
      DEEPCODE_API_KEY: env.key,
      DEEPCODE_BASE_URL: env.url,
    })) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
  const store = new ApiConnectionStore(join(root, 'api.json'))
  const baseUrl =
    'http://127.0.0.1:' + (server.address() as { port: number }).port
  const claude = store.save({
    name: 'Claude',
    type: 'claude',
    model: 'claude-test',
    baseUrl,
    apiKey: 'fixture-key',
    revision: 0,
  })
  const gemini = store.save({
    name: 'Gemini',
    type: 'gemini',
    model: 'gemini-test',
    baseUrl,
    apiKey: 'fixture-key',
    revision: 1,
  })
  const models = new KnowledgeModels(store)

  assert.equal(await models.complete(claude.id, '整理', '正文'), 'Claude 结果')

  assert.equal(await models.complete(gemini.id, '整理', '正文'), 'Gemini 结果')

  process.env.DEEPCODE_API_KEY = 'fixture-key'

  process.env.DEEPCODE_BASE_URL = baseUrl

  assert.equal(
    await completeWithKnowledgeNative(
      'deepseek',
      'selected-model',
      '整理',
      '正文',
    ),
    'DeepSeek 结果',
  )

  assert.deepEqual(
    requests.map((request) => request.path),
    [
      '/v1/messages',
      '/v1beta/models/gemini-test:generateContent',
      '/chat/completions',
    ],
  )

  assert.ok(requests.every(({ body }) => !body.tools))
})

test('原生 Claude 文本运行器禁用工具并隔离任务；Gemini ACP 使用所选模型、强度并拒绝工具请求', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-native-text-'))
  const previous = {
    claude: process.env.CLAUDE_BIN,
    gemini: process.env.GEMINI_BIN,
  }
  const claude = join(root, 'claude.mjs')
  const gemini = join(root, 'gemini.mjs')

  writeFileSync(
    claude,
    `let prompt='';for await (const c of process.stdin){prompt+=c}const a=process.argv.slice(2);if(a.includes('--tools')&&a[a.indexOf('--tools')+1]===''&&a.includes('--no-session-persistence'))console.log('Claude '+prompt);else process.exitCode=1`,
  )

  writeFileSync(
    gemini,
    `import{createInterface}from'node:readline';const out=(x)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...x})+'\\n');createInterface({input:process.stdin}).on('line',l=>{const f=JSON.parse(l);let r={};if(!f.method)return;if(f.method==='initialize')r={protocolVersion:1,authMethods:[{id:'oauth-personal'}]};if(f.method==='session/new')r={sessionId:'text-session',configOptions:[{id:'model',category:'model'},{id:'thinking',category:'thought_level'}]};if(f.method==='session/prompt'){if(f.params.prompt[0].text.includes('DENY_TOOL'))out({id:'permission',method:'session/request_permission',params:{}});out({method:'session/update',params:{update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Gemini 正文'}}}});r={stopReason:'end_turn'}}out({id:f.id,result:r})})`,
  )

  process.env.CLAUDE_BIN = claude

  process.env.GEMINI_BIN = gemini

  t.after(() => {
    for (const [key, value] of Object.entries({
      CLAUDE_BIN: previous.claude,
      GEMINI_BIN: previous.gemini,
    })) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }

    rmSync(root, { recursive: true, force: true })
  })

  assert.match(
    await completeWithKnowledgeNative(
      'claude',
      'actual-model',
      '整理',
      '正文',
      'high',
    ),
    new RegExp('Claude 整理[\\s\\S]*正文'),
  )

  assert.equal(
    await completeWithKnowledgeNative(
      'gemini',
      'actual-model',
      '整理',
      '正文',
      'high',
    ),
    'Gemini 正文',
  )

  await assert.rejects(
    completeWithKnowledgeNative('gemini', 'actual-model', '整理', 'DENY_TOOL'),
    new RegExp('请求了工具'),
  )

  await assert.rejects(
    completeWithKnowledgeNative('unknown', 'actual-model', '整理', '正文'),
    new RegExp('不支持'),
  )
})
