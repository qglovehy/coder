import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import type { KnowledgeSnapshot } from '@coder/protocol/personalKnowledge'
import { PersonalKnowledge } from '../src/services/PersonalKnowledge'
import { ApiConnectionStore } from '../src/api/ApiConnectionStore'
import {
  KnowledgeModelContextError,
  KnowledgeModelOutputLimitError,
  KnowledgeModels,
} from '../src/services/KnowledgeModels'
import {
  KnowledgeProfileContext,
  type ProfileResult,
} from '../src/services/KnowledgeProfileContext'

/** 用输入中出现的标识模拟模型引用。
 * @param ids 本批覆盖的原始资料。
 */
function observation(ids: string[]): ProfileResult {
  return {
    findings: [
      {
        category: 'reasoning',
        markdown: '核实依据',
        sources: [...new Set(ids)],
      },
    ],
    personaRules: [],
    questions: [],
  }
}

test('M4 画像支持五档，空正文或截断时原档重试，保留全部 18 份依据', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'profile-m4-'))
  const requests: Record<string, unknown>[] = []
  const server = createServer(async (request, response) => {
    let raw = ''

    for await (const chunk of request) {
      raw += chunk
    }
    const body = JSON.parse(raw)
    const { sources } = JSON.parse(body.messages.at(-1).content)
    const full = JSON.stringify(
      observation(sources.map((s: { id: string }) => s.id)),
    )
    const truncated = requests.length % 2 === 0
    const { analysis } = library.handle('knowledge.status', {}) as KnowledgeSnapshot

    assert.equal(analysis?.status, 'running')

    assert.equal(analysis.reviewed, 0)

    assert.equal(analysis.progress?.phase, 'reading')

    assert.equal(analysis.progress.batch, 1)

    assert.equal(analysis.progress.retry, truncated ? undefined : 'output')

    assert.ok(analysis.elapsedMs! >= analysis.progress.waitingMs!)

    requests.push(body)

    response.setHeader('Content-Type', 'application/json')

    response.end(
      JSON.stringify(
        request.url === '/v1/messages'
          ? {
              stop_reason: truncated ? 'max_tokens' : 'end_turn',
              content: [
                { type: 'text', text: truncated ? full.slice(0, 10) : full },
              ],
            }
          : {
              choices: [
                {
                  finish_reason: truncated ? 'length' : 'stop',
                  message: {
                    reasoning_content: '内部推理',
                    content: truncated ? '' : full,
                  },
                },
              ],
            },
      ),
    )
  })

  t.after(() => {
    server.close()

    rmSync(directory, { recursive: true, force: true })
  })

  server.listen(0, '127.0.0.1')

  await once(server, 'listening')
  const store = new ApiConnectionStore(join(directory, 'connections.json'))
  const models = new KnowledgeModels(store)
  const library = new PersonalKnowledge(models, directory)

  for (let i = 0; i < 18; i++) {
    library.handle('knowledge.createNote', {
      title: '记录' + i,
      category: 'goals',
      markdown: '验证结果' + i,
    })
  }

  for (const type of ['deepseek', 'claude']) {
    store.save({
      name: type,
      model: 'MiniMax-M4',
      type,
      baseUrl:
        'http://127.0.0.1:' + (server.address() as { port: number }).port,
      apiKey: 'test-key',
      revision: store.list().revision,
    })
    const model = models.list().find(({ label }) => label.startsWith(type))!
    const levels = ['low', 'medium', 'high', 'xhigh', 'max']

    assert.deepEqual(model.efforts, levels)

    await assert.rejects(models.complete(model.id, '', '', 'none'), new RegExp('不支持'))

    for (const effort of levels) {
      library.handle('knowledge.analyze', {
        modelId: model.id,
        allSources: true,
        effort,
      })

      for (let i = 0; i < 100; i++) {
        const snapshot = library.handle(
          'knowledge.status',
          {},
        ) as KnowledgeSnapshot

        if (snapshot.analysis?.status !== 'running') {
          break
        }

        await delay(10)
      }
      const { analysis } = library.handle(
        'knowledge.status',
        {},
      ) as KnowledgeSnapshot

      assert.equal(analysis?.status, 'ready', analysis?.error)

      assert.equal(analysis.effort, effort)

      assert.equal(analysis.progress, undefined)

      assert.ok(analysis.elapsedMs! >= 0)

      assert.equal(analysis.findings[0].sources.length, 18)

      assert.equal(requests.length, 2)
      const claude = type === 'claude'

      assert.deepEqual(
        requests.map((body) =>
          claude ? body.output_config : body.reasoning_effort,
        ),
        claude ? [{ effort }, { effort }] : [effort, effort],
      )

      assert.deepEqual(
        requests.map((body) =>
          claude ? body.max_tokens : body.max_completion_tokens,
        ),
        [16384, 32768],
      )

      requests.length = 0
    }
  }
})

test('汇总持续触及输出上限时只重试一次，不接收残缺结果', async () => {
  let calls = 0
  const context = new KnowledgeProfileContext(
    8192,
    '画像',
    async () => {
      calls++
      throw new KnowledgeModelOutputLimitError('输出长度上限')
    },
    (text) => JSON.parse(text),
  )

  await assert.rejects(
    context.merge(
      [observation(['a']), observation(['b'])],
      [{ id: 'a' }, { id: 'b' }],
    ),
    new RegExp('输出长度上限'),
  )

  assert.equal(calls, 2)
})

test('手选超过 240 KB 的笔记按本地窗口分段，多层汇总保留每份原文与引用', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'profile-window-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const window = 8192
  const originals = new Map<string, string>()
  const received = new Map<string, string>()
  let merges = 0
  let reduced = 0
  let batches = 0
  const library = new PersonalKnowledge(
    {
      list: () => [{ id: 'local', label: '本地模型' }],
      contextWindow: () => window,
      complete: async (
        _id,
        instruction,
        input,
        _effort,
        _signal,
        outputLimit,
      ) => {
        assert.ok(
          Buffer.byteLength(instruction + input) + outputLimit! + 512 <= window,
        )

        assert.equal(outputLimit, 2048)
        const { sources, observations } = JSON.parse(input)
        const { analysis } = library.handle('knowledge.status', {}) as KnowledgeSnapshot
        const completed = [...received].filter(
          ([id, text]) => originals.get(id) === text,
        ).length

        assert.equal(analysis?.reviewed, completed)

        if (sources) {
          assert.equal(analysis?.progress?.phase, 'reading')

          assert.equal(analysis.progress.batch, ++batches)

          for (const { id, text } of sources) {
            assert.ok(text.length > 0)

            assert.ok(text.isWellFormed())

            received.set(id, (received.get(id) ?? '') + text)
          }

          return JSON.stringify(
            observation(sources.map(({ id }: { id: string }) => id)),
          )
        }

        const remaining = batches - reduced

        assert.equal(analysis?.progress?.remaining, remaining)

        assert.equal(analysis.progress.phase, remaining === observations.length ? 'final' : 'merging')

        merges++

        reduced += observations.length - 1

        return JSON.stringify(
          observation(
            observations.flatMap(
              (result: ProfileResult) => result.findings[0].sources,
            ),
          ),
        )
      },
    },
    directory,
  )

  for (let i = 0; i < 7; i++) {
    const markdown =
      '开头' + i + '验证中文🧭"记录"。\n'.repeat(1300) + '结尾' + i
    const { id } = library.handle('knowledge.createNote', {
      title: '记录' + i,
      category: 'goals',
      markdown,
    }) as { id: string }

    originals.set(id, markdown)
  }

  assert.ok(
    [...originals.values()].reduce(
      (sum, text) => sum + Buffer.byteLength(text),
      0,
    ) > 240000,
  )

  library.handle('knowledge.analyze', {
    modelId: 'local',
    sourceIds: [...originals.keys()],
  })

  for (let i = 0; i < 50; i++) {
    const snapshot = library.handle('knowledge.status', {}) as KnowledgeSnapshot
    const analysis = snapshot.analysis!

    if (analysis.status !== 'running') {
      assert.equal(analysis.status, 'ready', analysis.error)

      assert.deepEqual(received, originals)

      assert.equal(analysis.reviewed, originals.size)

      assert.deepEqual(analysis.findings[0].sources, [...originals.keys()])

      assert.ok(batches > originals.size)

      assert.ok(merges > 2)

      assert.equal(reduced, batches - 1)

      return
    }

    await delay(10)
  }

  assert.fail('画像分析没有完成')
})

test('超过服务端窗口时仅缩小失败批次，普通错误不重试', async () => {
  const accepted: string[] = []
  let failed = 0
  const context = new KnowledgeProfileContext(
    32768,
    '画像',
    async (_instruction, input) => {
      if (Buffer.byteLength(input) > 4800) {
        failed++
        throw new KnowledgeModelContextError()
      }

      const { sources } = JSON.parse(input)

      accepted.push(sources[0].text)

      return JSON.stringify(observation([sources[0].id]))
    },
    (text) => JSON.parse(text),
  )

  await context.read([{ id: 'a', text: '第一份' }], true)
  const long = '甲'.repeat(6000)

  await context.read([{ id: 'b', text: long }], true)

  assert.equal(accepted.join(''), '第一份' + long)

  assert.ok(failed > 0 && failed <= 4)
  let calls = 0
  const offline = new KnowledgeProfileContext(
    8192,
    '画像',
    async () => {
      calls++
      throw new Error('断网')
    },
    (text) => JSON.parse(text),
  )

  await assert.rejects(offline.read([{ id: 'a', text: '内容' }], false), new RegExp('断网'))

  assert.equal(calls, 1)
})

test('长问答只归纳一次，过长的中间结果也要为汇总预留空间', async () => {
  const seen: string[] = []
  const context = new KnowledgeProfileContext(
    8192,
    '画像',
    async (instruction, input, outputLimit) => {
      assert.ok(
        Buffer.byteLength(instruction + input) + outputLimit + 512 <= 8192,
      )
      const data = JSON.parse(input)

      if (data.answer) {
        seen.push(data.answer)

        return '保留补充说明'
      }

      assert.equal(data.answers[0].answer, '保留补充说明')

      return JSON.stringify(
        observation(
          data.observations.flatMap(
            (item: ProfileResult) => item.findings[0].sources,
          ),
        ),
      )
    },
    (text) => JSON.parse(text),
  )
  const answers = Array.from({ length: 15 }, (_, i) => ({
    question: '问题' + i,
    answer: '回答'.repeat(900),
  }))

  await context.prepareAnswers(answers)

  assert.equal(
    seen.join('\n').replaceAll('\n', ''),
    answers.map(({ question, answer }) => question + answer).join(''),
  )
  const results = ['a', 'b', 'c', 'd', 'e'].map((id) => {
    const result = observation([id])

    result.findings[0].markdown = '较长的观察'.repeat(140)

    return result
  })
  const all = await context.merge(
    results,
    ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id })),
  )

  assert.deepEqual(all.findings[0].sources, ['a', 'b', 'c', 'd', 'e'])
})

test('小窗口汇总保留不同来源，固定指令超过窗口时提前停止', async () => {
  const sources = [{ id: 'a' }, { id: 'b' }]
  const context = new KnowledgeProfileContext(
    4096,
    '画像',
    async (instruction, input, limit) => {
      assert.ok(Buffer.byteLength(instruction + input) + 512 + limit <= 4096)

      const { observations } = JSON.parse(input) as {
        observations: ProfileResult[]
      }

      return JSON.stringify(
        observation(
          observations.flatMap((item) =>
            item.findings.flatMap((finding) => finding.sources),
          ),
        ),
      )
    },
    (text) => JSON.parse(text),
  )
  const summaries = sources.map(({ id }) => {
    const summary = observation([id])

    summary.findings = Array.from({ length: 12 }, () => ({
      ...summary.findings[0],
      markdown: '重复的观察'.repeat(100),
    }))

    return summary
  })
  const result = await context.merge(summaries, sources)

  assert.deepEqual(result.findings[0].sources, ['a', 'b'])

  assert.throws(
    () =>
      new KnowledgeProfileContext(
        4096,
        '超长指令'.repeat(500),
        async () => '',
        () => observation([]),
      ),
    KnowledgeModelContextError,
  )
})
