import assert from 'node:assert/strict'
import { mkdtempSync, unlinkSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import test from 'node:test'
import {
  RagIndex,
  ragChunkPlan,
  searchRagText,
  splitRagText,
  type RagDocument,
} from '@coder/rag'
import { RagRepository } from '../src/RagRepository'
import { rerankPassages } from '../src/RagReranking'
import { groupRagPassages } from '../src/RagChunking'
import { ragWords } from '../src/RagText'

test('keeps headings and image descriptions in order without indexing image paths', () => {
  assert.deepEqual(
    splitRagText(
      '# 审核\n\n要求双人审核。\n\n![流程图](./a.png)\n\n下一步提交。',
    ),
    ['审核\n要求双人审核。', '审核\n[图片 流程图]', '审核\n下一步提交。'],
  )
})

test('a source without embeddings can retrieve excerpts matching its tags', async () => {
  const source: RagDocument = {
    id: 'release',
    kind: 'report',
    title: 'Release notes',
    category: 'deployment',
    date: '2026-12-12',
    text: 'Service restarted successfully.',
    tags: ['gate-12'],
  }

  /** Stream fixture data through the same contract used by source adapters. */
  async function* documents() {
    yield source
  }

  assert.deepEqual(await searchRagText('gate-12', documents(), Infinity), [
    { title: source.title, date: source.date, excerpt: source.text },
  ])

  assert.deepEqual(await searchRagText('unrelated', documents(), Infinity), [])
})

test('long tables retain headers and rows with and without model grouping', () => {
  const header = '| 项目 | 状态 |\n| --- | --- |'
  const rows = Array.from(
    { length: 9 },
    (_, index) => '| 项目' + index + ' | ' + '已复核'.repeat(30) + ' |',
  )
  const blocks = splitRagText(
    '# 验收\n\n请核对以下进度。\n\n' + [header, ...rows].join('\n'),
  )
  const grouped = groupRagPassages(blocks, [])
  const tables = grouped.filter((chunk) => chunk.includes(header))

  assert.ok(tables.length > 1)

  assert.deepEqual(
    tables.flatMap((chunk) => chunk.split('\n').slice(3)),
    rows,
  )

  assert.ok(grouped.every((chunk) => Array.from(chunk).length <= 480))
})

test('updating and deleting a material removes its old keyword and vector hits', () => {
  const db = new RagRepository(':memory:')
  const source = {
    id: 'id',
    title: '记录',
    date: '2026-01-01',
    kind: 'document' as const,
    category: '笔记',
    text: '',
  }
  const original = Float32Array.of(1, 0)
  const replacement = Float32Array.of(0, 1)

  try {
    db.useModel('small')

    db.replace('one', 'first', source, [{ text: '双人审核', vector: original }])

    assert.equal(db.search('双人审核', original)[0]?.text, '双人审核')

    db.replace('one', 'second', source, [
      { text: '设备验收', vector: replacement },
    ])

    assert.deepEqual(db.search('双人审核', original), [])

    assert.equal(db.search('设备验收', replacement)[0]?.text, '设备验收')

    db.remove(['one'])

    assert.deepEqual(db.search('设备验收', replacement), [])
  } finally {
    db.close()
  }
})

test('duplicate imports and repeated passages cannot fill all retrieval slots', () => {
  const db = new RagRepository(':memory:')
  const vector = Float32Array.of(1, 0)
  const source = {
    id: 'rag',
    title: 'RAG是什么',
    date: '2026-01-01',
    kind: 'source' as const,
    category: '资料',
    text: '',
  }

  try {
    db.useModel('test')

    for (let index = 0; index < 8; index++) {
      db.replace('copy-' + index, 'v1', { ...source, id: 'copy-' + index }, [
        {
          text:
            index % 2
              ? ' 检索增强生成。\r\n引用原文。 '
              : '检索增强生成。\n引用原文。',
          vector,
        },
      ])
    }

    db.replace('other-passages', 'v1', source, [
      { text: 'RAG先查询再生成。', vector },
      { text: 'RAG使用外部知识。', vector },
    ])
    const hits = db.search('RAG', vector)

    assert.equal(hits.length, 3)

    assert.equal(
      new Set(
        hits.map(({ text }) =>
          text.trim().replace(new RegExp('\\r\\n', 'g'), '\n'),
        ),
      ).size,
      3,
    )

    assert.ok(hits.some(({ text }) => text === 'RAG先查询再生成。'))

    assert.ok(hits.some(({ text }) => text === 'RAG使用外部知识。'))
  } finally {
    db.close()
  }
})

test('historical search terms resume without regenerating successful originals', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-rag-search-terms-'))
  const calls: string[] = []
  let enabled = false
  let offline = true
  let notifyWaiting!: () => void
  const waiting = new Promise<void>((resolve) => {
    notifyWaiting = resolve
  })
  let releaseExtraction!: () => void
  const release = new Promise<void>((resolve) => {
    releaseExtraction = resolve
  })
  const index = new RagIndex(
    {
      directory: () => directory,
      async *documents() {
        for (const id of ['one', 'two', 'three']) {
          yield {
            id,
            kind: 'note',
            date: '2026-12-31',
            title: '积雪观察',
            category: 'notes',
            text: id + ' 低温下冰晶逐步积累。',
          }
        }
      },
      searchTerms: () =>
        enabled
          ? async ({ id }) => {
              calls.push(id)

              if (id === 'two' && offline) {
                notifyWaiting()

                await release

                return
              }

              return id !== 'two' ? ['降雪记录'] : []
            }
          : undefined,
    },
    {
      revision: 'test',
      embed: async (values) => values.map(() => Float32Array.of(1, 0)),
    },
  )

  context.after(async () => {
    releaseExtraction()

    await index.close()

    unlinkSync(join(directory, 'index.sqlite'))

    rmdirSync(directory)
  })

  await index.refresh()

  enabled = true

  await index.refresh()

  assert.deepEqual(calls, [])

  index.startSearchTermsBackfill()

  await waiting

  assert.deepEqual(index.searchTermsBackfill, {
    status: 'running',
    processed: 1,
    checked: 1,
    total: 3,
  })

  releaseExtraction()

  await index.refresh()

  assert.deepEqual(index.searchTermsBackfill, {
    status: 'failed',
    processed: 2,
    checked: 3,
    failed: 1,
    total: 3,
  })

  assert.deepEqual(calls, ['one', 'two', 'three'])

  offline = false

  index.startSearchTermsBackfill()

  await index.refresh()

  assert.deepEqual(index.searchTermsBackfill, {
    status: 'completed',
    processed: 0,
    checked: 1,
    total: 1,
  })

  assert.deepEqual(calls, ['one', 'two', 'three', 'two'])

  index.startSearchTermsBackfill()

  await index.refresh()

  assert.deepEqual(index.searchTermsBackfill, {
    status: 'completed',
    processed: 0,
    checked: 0,
    total: 0,
  })

  assert.deepEqual(calls, ['one', 'two', 'three', 'two'])
})

test('new and edited notes get search terms only on request', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-rag-manual-terms-'))
  const calls: string[] = []
  let body = 'Deployment instructions'
  const index = new RagIndex(
    {
      directory: () => directory,
      async *documents() {
        yield {
          id: 'one',
          kind: 'note',
          date: '',
          title: 'Deployment',
          category: 'notes',
          text: body,
        }
      },
      searchTerms: () => async ({ text }) => {
        calls.push(text)

        return ['release checklist']
      },
    },
    {
      revision: 'test',
      embed: async (values) =>
        values.map((value) =>
          value === 'query: release checklist'
            ? Float32Array.of(0.8, 0.6)
            : Float32Array.of(1, 0),
        ),
    },
  )

  context.after(async () => {
    await index.close()

    unlinkSync(join(directory, 'index.sqlite'))

    rmdirSync(directory)
  })

  await index.refresh()

  assert.deepEqual(calls, [])

  assert.deepEqual(await index.retrieve('release checklist'), [])

  body = 'Updated deployment instructions'

  index.invalidate({ id: 'one', kind: 'note' })

  await index.refresh()

  assert.deepEqual(calls, [])

  assert.equal((await index.retrieve(body))?.[0]?.excerpt, body)

  index.startSearchTermsBackfill()

  await index.refresh()

  assert.deepEqual(calls, [body])

  assert.equal((await index.retrieve('release checklist'))?.[0]?.excerpt, body)

  const previous = body

  body = 'Revised deployment instructions'

  index.invalidate({ id: 'one', kind: 'note' })

  await index.refresh()

  assert.deepEqual(calls, [previous])

  assert.deepEqual(await index.retrieve('release checklist'), [])

  index.startSearchTermsBackfill()

  await index.refresh()

  assert.deepEqual(calls, [previous, body])
})

test('restoring search uses default segments even for notes with legacy grouping', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-rag-restore-'))
  const content = 'Alpha describes deployment.\n\nBeta describes rollback.'
  let ignoreChunkPlan = false
  const index = new RagIndex(
    {
      directory: () => directory,
      ignoreChunkPlan: () => ignoreChunkPlan,
      /** Expose an original with a previously saved model grouping. */
      async *documents() {
        yield {
          id: 'one',
          kind: 'note',
          title: 'Instructions',
          category: 'notes',
          date: '',
          text: content,
          chunkPlan: ragChunkPlan(content, []),
        }
      },
    },
    {
      revision: 'test',
      embed: async (values) => values.map(() => Float32Array.of(1, 0)),
    },
  )

  context.after(async () => {
    await index.close()

    unlinkSync(join(directory, 'index.sqlite'))

    rmdirSync(directory)
  })

  await index.refresh()

  assert.equal((await index.retrieve('Alpha'))?.[0]?.excerpt, content)

  ignoreChunkPlan = true

  index.startSearchRestore()

  await index.refresh()

  assert.equal(index.searchOptimization?.processed, 1)

  assert.equal((await index.retrieve('Alpha'))?.[0]?.excerpt, 'Alpha describes deployment.')

  assert.equal((await index.retrieve('Beta'))?.[0]?.excerpt, 'Beta describes rollback.')
})

test('historical extraction stops when the embedding model disappears and can be retried', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-rag-missing-embedding-'))
  let notifyWaiting!: () => void
  const waiting = new Promise<void>((resolve) => {
    notifyWaiting = resolve
  })
  let releaseExtraction!: () => void
  const release = new Promise<void>((resolve) => {
    releaseExtraction = resolve
  })
  let revision: string | undefined = 'test'
  let enabled = false
  const calls: string[] = []
  const index = new RagIndex(
    {
      directory: () => directory,
      async *documents() {
        yield {
          id: 'one',
          kind: 'note',
          date: '',
          title: 'Deployment',
          category: 'notes',
          text: 'Deployment instructions',
        }
      },
      searchTerms: () =>
        enabled
          ? async ({ id }) => {
              calls.push(id)

              notifyWaiting()

              await release

              return ['release checklist']
            }
          : undefined,
    },
    {
      get revision() {
        return revision
      },
      embed: async (values) => values.map(() => Float32Array.of(1, 0)),
    },
  )

  context.after(async () => {
    releaseExtraction()

    await index.close()

    unlinkSync(join(directory, 'index.sqlite'))

    rmdirSync(directory)
  })

  await index.refresh()

  enabled = true

  index.startSearchTermsBackfill()
  const refresh = index.refresh()

  await waiting

  revision = undefined

  index.modelChanged()

  assert.equal(index.searchTermsBackfill?.status, 'failed')

  releaseExtraction()

  await refresh

  assert.equal(index.searchTermsBackfill?.processed, 0)

  revision = 'test'

  index.startSearchTermsBackfill()

  await index.refresh()

  assert.deepEqual(calls, ['one', 'one'])

  assert.equal(index.searchTermsBackfill?.status, 'completed')
})

test('RAG expands follow-up recall, keeps explicit new queries independent and falls back on inference failure', async (context) => {
  const folder = mkdtempSync(join(tmpdir(), 'coder-rag-rerank-'))
  const requests: string[] = []
  const question = '那失败后怎么恢复？'
  const history = ['介绍向量索引']
  const source: RagDocument = {
    id: 'index',
    title: '向量索引',
    date: '2026-01-01',
    kind: 'source',
    category: '资料',
    text: '校验分片，重建本地索引。',
  }
  let supplementalFailure: 'error' | 'timeout' | undefined
  const index = new RagIndex(
    {
      directory: () => folder,
      documents: async function* () {
        for (let item = 0; item < 14; item++) {
          yield {
            ...source,
            id: 'other-' + item,
            title: '付款流程 ' + item,
            text: '付款失败后恢复交易，方案 ' + item,
          }
        }

        yield source

        yield {
          ...source,
          id: 'rebuild',
          title: '嵌入库故障处置',
          text: '检查分片后重新生成检索数据。',
        }

        yield {
          ...source,
          id: 'verify',
          title: '语义检索修复验收',
          text: '用已知样本验证数据重建结果。',
        }

        yield {
          ...source,
          id: 'office',
          title: '办公登记',
          text: '更新月报登记台账。',
        }
      },
    },
    {
      revision: 'test',
      /** Model separate subjects and simulate supplemental inference failures.
       * @param values E5 inputs for indexing and queries in the test.
       */
      async embed(values) {
        requests.push(...values)

        if (values[0].startsWith('query: ') && values[0].includes('\n')) {
          if (supplementalFailure === 'error') {
            throw new Error('supplemental inference failed')
          }

          if (supplementalFailure === 'timeout') {
            return new Promise<Float32Array[]>((resolve) => {
              const timer = globalThis.setTimeout(() => resolve([]), 4000)

              context.after(() => clearTimeout(timer))
            })
          }
        }

        const vectors = new Map([
          ['passage: 嵌入库故障处置', Float32Array.of(0.83, 0, 0.558)],
          ['passage: 语义检索修复验收', Float32Array.of(0.825, 0, 0.565)],
          ['passage: 办公登记', Float32Array.of(0.831, 0.359, 0.425)],
        ])

        return values.map((value) => {
          if (value.includes('向量索引')) {
            return Float32Array.of(1, 0, 0)
          }

          return (
            vectors.get(value.split('\n', 1)[0]) ??
            Float32Array.of(0.65, 0.76, 0)
          )
        })
      },
    },
  )

  context.after(async () => {
    await index.close()

    unlinkSync(join(folder, 'index.sqlite'))

    rmdirSync(folder)
  })

  await index.refresh()

  requests.length = 0

  const primary = await index.retrieve(question)

  assert.equal(primary?.length, 6)

  assert.equal(
    primary?.some(({ id }) => id === 'index'),
    false,
  )

  const citations = await index.retrieve(question, {
    history,
    citationOffset: 3,
  })

  assert.deepEqual(
    citations?.map(({ id }) => id),
    ['index', 'rebuild', 'verify'],
  )

  assert.deepEqual(
    citations?.map(({ number }) => number),
    [4, 5, 6],
  )

  assert.ok(requests.includes('query: ' + question + '\n' + history[0]))

  requests.length = 0
  const unrelated = await index.retrieve('付款失败怎么恢复？', { history })

  assert.equal(
    unrelated?.some(({ id }) => id === 'index'),
    false,
  )

  assert.ok(unrelated?.every(({ title }) => title.startsWith('付款流程 ')))

  assert.deepEqual(requests, ['query: 付款失败怎么恢复？'])

  for (const failure of ['error', 'timeout'] as const) {
    supplementalFailure = failure

    assert.deepEqual(await index.retrieve(question, { history }), primary)
  }
})

test('RAG keeps complementary synonyms and filters duplicate bodies, weak vector neighbors and incidental keywords', async (context) => {
  const folder = mkdtempSync(join(tmpdir(), 'coder-rag-relevance-'))
  const documents = [
    {
      id: 'lexical',
      title: 'Invoice reconciliation',
      text: 'Check both amounts.',
    },
    { id: 'synonym', title: '账单核对', text: '逐笔检查账单和付款金额。' },
    { id: 'copy', title: '账单核对备份', text: '逐笔检查账单和付款金额。' },
    {
      id: 'related',
      title: '应收款对账',
      text: '逐笔检查账单和付款金额，汇率按付款日计算。',
    },
    {
      id: 'neighbor',
      title: 'Garden schedule',
      text: 'Water plants on Monday.',
    },
    {
      id: 'incidental',
      title: 'Invoice stationery',
      text: 'Use thicker paper.',
    },
    {
      id: 'misleading',
      title: 'Office snacks',
      text: 'Order more tea on Friday.',
    },
    { id: 'warehouse', title: 'Shipment status warehouse', text: '已完成。' },
    { id: 'dispatch', title: 'Shipment status dispatch', text: '已完成。' },
  ]
  const vectors = new Map([
    ['query: invoice reconciliation', Float32Array.of(1, 0, 0)],
    ['query: travel booking', Float32Array.of(0, 0, 1)],
    ['query: shipment status', Float32Array.of(-1, 0, 0)],
    ['passage: 账单核对', Float32Array.of(0.9, 0.436, 0)],
    ['passage: 账单核对备份', Float32Array.of(0.89, 0.456, 0)],
    ['passage: 应收款对账', Float32Array.of(0.83, 0.558, 0)],
    ['passage: Garden schedule', Float32Array.of(0.8, 0.6, 0)],
    ['passage: Office snacks', Float32Array.of(0, 0.6, 0.8)],
  ])
  const index = new RagIndex(
    {
      directory: () => folder,
      documents: async function* () {
        for (const document of documents) {
          yield {
            ...document,
            date: '2026-01-01',
            kind: 'source',
            category: 'notes',
          }
        }
      },
    },
    {
      revision: 'test',
      embed: async (values) =>
        values.map(
          (value) =>
            vectors.get(value.split('\n', 1)[0]) ?? Float32Array.of(0, 1, 0),
        ),
    },
  )

  context.after(async () => {
    await index.close()

    unlinkSync(join(folder, 'index.sqlite'))

    rmdirSync(folder)
  })

  await index.refresh()

  const citations = await index.retrieve('invoice reconciliation')

  assert.deepEqual(
    citations?.map(({ id }) => id),
    ['lexical', 'synonym', 'related'],
  )

  assert.deepEqual(
    await index.retrieve('invoice reconciliation', { limit: 3 }),
    citations,
  )

  assert.deepEqual(await index.retrieve('travel booking'), [])

  const statuses = await index.retrieve('shipment status')

  assert.deepEqual(statuses?.map(({ id }) => id).sort(), [
    'dispatch',
    'warehouse',
  ])
})

test('RAG returns up to six complete passages and skips those that do not fit', async (context) => {
  const folder = mkdtempSync(join(tmpdir(), 'coder-rag-excerpt-budget-'))
  const title = '发票归档'
  const documents = new Map([
    ...Array.from({ length: 6 }, (_, index): [string, string] => [
      'procedure-' + index,
      '第 ' +
        index +
        ' 套办法。' +
        '归档核对时请同时检查影像、凭证和台账。'.repeat(20),
    ]),
    ['receiving', '财务岗在签收当天归档，保留经办人记录。'],
    ['audit', '稽核岗单独保存复核记录。'],
  ])
  const index = new RagIndex(
    {
      directory: () => folder,
      documents: async function* () {
        for (const [id, text] of documents) {
          yield {
            id,
            title,
            text,
            date: '2026-01-01',
            kind: 'source',
            category: 'notes',
          }
        }
      },
    },
    {
      revision: 'test',
      embed: async (values) => values.map(() => Float32Array.of(1, 0)),
    },
  )

  context.after(async () => {
    await index.close()

    unlinkSync(join(folder, 'index.sqlite'))

    rmdirSync(folder)
  })

  await index.refresh()

  const citations = await index.retrieve(title)

  assert.equal(citations?.length, 6)

  assert.ok(
    citations?.every(({ id, excerpt }) => excerpt === documents.get(id)),
  )

  const limited = await index.retrieve(title, { bytes: 250, citationOffset: 2 })

  assert.deepEqual(limited?.map(({ id }) => id).sort(), ['audit', 'receiving'])

  assert.deepEqual(
    limited?.map(({ number }) => number),
    [3, 4],
  )

  assert.ok(limited?.every(({ id, excerpt }) => excerpt === documents.get(id)))
})

test('RAG promotes exact identifiers from deeper candidates and favors complementary excerpts', () => {
  const source: RagDocument = {
    id: 'runbook',
    title: 'Recovery',
    date: '2026-01-01',
    kind: 'source',
    category: 'notes',
    text: '',
  }
  const originals = Array.from({ length: 9 }, (_, index) => ({
    ...source,
    id: 'other-' + index,
    text: 'Recovery for E5030 service ' + index,
    distance: 0,
  }))
  const restart = 'E503 recovery: restart the worker and verify the response.'
  const verify = 'E503 recovery: inspect the logs after reboot.'

  const candidates = [
    ...originals,
    { ...source, text: restart },
    { ...source, id: 'copy', title: 'Recovery copy', text: restart },
    { ...source, text: verify },
  ].map((passage) => ({
    ...passage,
    indexedWords: ragWords(passage.title + '\n' + passage.text).join(' '),
  }))
  const passages = rerankPassages('Ｅ５０３ recovery', candidates, undefined)

  assert.deepEqual(
    passages.slice(0, 2).map(({ text }) => text),
    [restart, verify],
  )

  assert.ok(passages.every(({ text }) => text === restart || text === verify))
})

test('a new source kind uses common ingestion, tag search, chunk plans and removal', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-rag-source-'))
  const embeds: string[] = []
  const identity = { id: 'build-report', kind: 'deployment-report' as const }
  const text =
    'First check passed.\n\nSecond check passed.\n\nFinal review pending.'
  const documents = new Map<string, RagDocument<'deployment-report'>>([
    [
      identity.id,
      {
        ...identity,
        title: 'December release',
        date: '2026-12-01',
        category: 'release',
        text,
        tags: [' ＧＡＴＥ-12 ', 'gate-12'],
        chunkPlan: ragChunkPlan(text, [2]),
      },
    ],
  ])
  const index = new RagIndex(
    {
      directory: () => directory,
      documents: async function* () {
        yield* documents.values()
      },
    },
    {
      revision: 'test',
      embed: async (values) => {
        embeds.push(...values)

        return values.map((value) =>
          value.startsWith('query: ')
            ? Float32Array.of(0, 1)
            : Float32Array.of(1, 0),
        )
      },
    },
  )

  context.after(async () => {
    await index.close()

    unlinkSync(join(directory, 'index.sqlite'))

    rmdirSync(directory)
  })

  await index.refresh()

  assert.deepEqual(embeds, [
    'passage: December release gate-12\nFirst check passed.\n\nSecond check passed.',
    'passage: December release gate-12\nFinal review pending.',
  ])

  const matches = await index.retrieve('gate-12')

  assert.equal(matches?.[0]?.kind, identity.kind)

  embeds.length = 0
  const document = documents.get(identity.id)!

  document.tags = ['gate-12']

  await index.refresh()

  assert.deepEqual(embeds, [])

  document.text = 'Updated review only.'

  index.invalidate(identity)

  await index.refresh()

  assert.deepEqual(embeds, [
    'passage: December release gate-12\nUpdated review only.',
  ])

  documents.delete(identity.id)

  index.invalidate(identity)

  await index.refresh()

  assert.deepEqual(await index.retrieve('gate-12'), [])
})

test('switching models suspends old vector space and rebuilds passages from originals', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'coder-knowledge-index-'))
  const embedding = {
    revision: 'small',
    embed: async (values: string[]) =>
      values.map(() =>
        embedding.revision === 'small'
          ? Float32Array.of(1, 0)
          : Float32Array.of(0, 1, 0),
      ),
  }
  const index = new RagIndex(
    {
      directory: () => folder,
      documents: async function* () {
        yield {
          id: 'note',
          title: '验收记录',
          kind: 'document',
          date: '2026-01-01',
          category: '笔记',
          text: '双人审核',
        }
      },
    },
    embedding,
  )

  try {
    await index.refresh()

    assert.equal((await index.retrieve('双人审核'))?.[0]?.excerpt, '双人审核')

    embedding.revision = 'large'

    index.modelChanged()

    assert.equal(await index.retrieve('双人审核'), undefined)

    await index.refresh()

    assert.equal((await index.retrieve('双人审核'))?.[0]?.excerpt, '双人审核')
  } finally {
    index.close()

    unlinkSync(join(folder, 'index.sqlite'))

    rmdirSync(folder)
  }
})

test('repeated autosaves index the latest version without embedding intermediate text', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'coder-knowledge-autosave-'))
  const embedded: string[] = []
  let body = '最初内容'
  const index = new RagIndex(
    {
      directory: () => folder,
      documents: async function* () {
        yield {
          id: 'note',
          title: '笔记',
          kind: 'document',
          date: '2026-01-01',
          category: '笔记',
          text: body,
        }
      },
    },
    {
      revision: 'small',
      embed: async (inputs) => {
        embedded.push(...inputs)

        return inputs.map(() => Float32Array.of(1))
      },
    },
    { debounceMs: 5 },
  )

  try {
    await index.refresh()

    embedded.length = 0

    body = '中间版本'

    index.invalidate({ id: 'note', kind: 'document' }, true)

    await index.refresh()

    body = '最新版本'

    index.invalidate({ id: 'note', kind: 'document' }, true)

    assert.deepEqual(embedded, [])

    await setTimeout(15)

    await index.refresh()

    assert.deepEqual(embedded, ['passage: 笔记\n最新版本'])
  } finally {
    index.close()

    unlinkSync(join(folder, 'index.sqlite'))

    rmdirSync(folder)
  }
})
