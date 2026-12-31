import assert from 'node:assert/strict'
import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import {
  knowledgeChatFolderMaxBytes,
  type KnowledgeIndexTermsBackfill,
  type KnowledgeNoteImage,
  type KnowledgeSnapshot,
  type KnowledgeSource,
} from '@coder/protocol/personalKnowledge'
import { PersonalKnowledge } from '../src/services/PersonalKnowledge'
import { KnowledgeEmbedding } from '../src/services/KnowledgeEmbedding'

const model = { id: 'fixture-model', label: '测试模型' }
const fixed = new Date(2026, 11, 6, 21, 30)

test(
  'knowledge adapter formats the shared RAG citations after contextual recall',
  { timeout: 15000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'coder-knowledge-rag-'))
    const embedding = new KnowledgeEmbedding(join(directory, 'model'))

    t.mock.getter(embedding, 'revision', () => 'fixture-e5')

    t.mock.method(embedding, 'embed', async (values: string[]) =>
      values.map((value) =>
        value.includes('向量索引')
          ? Float32Array.of(1, 0)
          : Float32Array.of(0, 1),
      ),
    )
    const library = new PersonalKnowledge(
      { list: () => [], complete: async () => '' },
      directory,
      undefined,
      undefined,
      undefined,
      embedding,
    )

    t.after(() => {
      library.close()

      rmSync(directory, { recursive: true, force: true })
    })

    library.handle('knowledge.import', {
      title: '向量索引',
      type: 'document',
      date: '2026-12-01',
      text: '校验分片，重建本地索引。',
      daily: false,
    })

    library.handle('knowledge.import', {
      title: '付款流程',
      type: 'document',
      date: '2026-12-01',
      text: '付款失败后恢复交易。',
      daily: false,
    })

    while (library.busy && !t.signal.aborted) {
      await delay(10)
    }

    const question = '那失败后怎么恢复？'

    assert.match(
      (await library.conversationContext(question, 'all')) ?? '',
      new RegExp('付款流程', 'u'),
    )

    const contextual = await library.conversationContext(
      question,
      'all',
      undefined,
      2,
      ['介绍向量索引'],
    )

    assert.match(
      contextual ?? '',
      new RegExp(
        '"number":3,"title":"向量索引","date":"2026-12-01","excerpt":"校验分片，重建本地索引。"',
      ),
    )

    assert.doesNotMatch(contextual ?? '', new RegExp('付款流程', 'u'))
  },
)

test(
  'manual search optimization groups originals and indexes per-group search phrases',
  { timeout: 10_000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'coder-knowledge-optimize-'))
    const embedding = new KnowledgeEmbedding(join(directory, 'model'))

    t.mock.getter(embedding, 'revision', () => 'fixture-e5')

    t.mock.method(embedding, 'embed', async (values: string[]) =>
      values.map((value) =>
        value.includes('离线续传')
          ? Float32Array.of(0, 1)
          : Float32Array.of(1, 0),
      ),
    )
    const calls: string[] = []
    let invalid = true
    let blockRequestAt = 0
    let pendingSignal: AbortSignal | undefined
    const models = {
      list: () => [model],
      destination: () => ({ label: '线上测试模型', local: false }),
      /** Simulate grouped terms, an invalid batch and a cancellable request.
       * @param _id Selected fixture model.
       * @param _instruction Search optimization instructions.
       * @param input The original paragraphs in this batch.
       * @param _effort Configured reasoning effort.
       * @param signal Cancels the pending request.
       */
      async complete(
        _id: string,
        _instruction: string,
        input: string,
        _effort?: string,
        signal?: AbortSignal,
      ) {
        const { title, paragraphs } = JSON.parse(input)

        calls.push(title)

        if (calls.length === blockRequestAt) {
          pendingSignal = signal

          await delay(60_000, undefined, {
            signal: signal && AbortSignal.any([signal, t.signal]),
          })
        }

        return JSON.stringify({
          groups:
            title === '传输手册'
              ? [
                  { end: 2, terms: ['离线续传'] },
                  { end: paragraphs.length, terms: ['报表导出'] },
                ]
              : [
                  {
                    end:
                      invalid && paragraphs.length === 1
                        ? 0
                        : paragraphs.length,
                    terms: [],
                  },
                ],
        })
      },
    }
    /** Open the same fixture library and its persisted index. */
    function openLibrary() {
      return new PersonalKnowledge(
        models,
        directory,
        undefined,
        undefined,
        undefined,
        embedding,
      )
    }
    let library = openLibrary()

    t.after(() => {
      library.close()

      rmSync(directory, { recursive: true, force: true })
    })
    /** Wait for the background index to finish writing. */
    async function waitForIndex() {
      while (library.busy) {
        await delay(10, undefined, { signal: t.signal })
      }
    }
    /** Read the progress fields independently of the generated job identifier. */
    function progress() {
      const state = {
        ...(library.handle(
          'knowledge.searchOptimizationStatus',
          {},
        ) as KnowledgeIndexTermsBackfill),
      }

      delete state.jobId

      return state
    }

    library.handle('knowledge.configureSegment', { segmentModelId: model.id })
    const note = library.handle('knowledge.createNote', {
      title: '传输手册',
      category: 'knowledge',
      markdown:
        '断开连接时记住进度。\n\n再连接后从记录处继续。\n\n导出报表前选择列。',
    }) as { id: string }

    library.handle('knowledge.import', {
      title: '退款规则',
      type: 'document',
      date: '2026-12-01',
      daily: false,
      text: [
        '退款前核对订单。',
        '记录原付款金额。',
        '核对退款原因。',
        '由负责人审批。',
        '审批后通知客户。',
      ].join('\n\n'),
    })

    await waitForIndex()
    const original = library.handle('knowledge.document', note)

    assert.deepEqual(calls, [])

    assert.equal(
      await library.conversationContext('离线续传', 'all'),
      undefined,
    )

    assert.throws(
      () => library.handle('knowledge.optimizeSearch', { modelId: model.id }),
      new RegExp('请确认线上模型', 'u'),
    )

    assert.deepEqual(calls, [])

    const request = {
      modelId: model.id,
      destination: '线上测试模型',
      confirmOnline: true,
    }

    library.handle('knowledge.optimizeSearch', request)

    await waitForIndex()

    assert.deepEqual(new Set(calls), new Set(['传输手册', '退款规则']))

    assert.deepEqual(progress(), {
      status: 'failed',
      checked: 2,
      processed: 1,
      total: 2,
      failed: 1,
    })
    const found = await library.conversationContext('离线续传', 'all')

    assert.match(
      found ?? '',
      new RegExp('断开连接时记住进度。.*再连接后从记录处继续。', 's'),
    )

    assert.doesNotMatch(found ?? '', new RegExp('导出报表前选择列。'))

    assert.match(
      (await library.conversationContext('退款规则', 'all')) ?? '',
      new RegExp('退款前核对订单。'),
    )

    assert.deepEqual(library.handle('knowledge.document', note), original)

    invalid = false

    calls.length = 0

    library.handle('knowledge.optimizeSearch', request)

    await waitForIndex()

    assert.deepEqual(calls, ['退款规则', '退款规则'])

    assert.deepEqual(progress(), {
      status: 'completed',
      checked: 2,
      processed: 2,
      total: 2,
    })

    library.close()

    library = openLibrary()

    library.start()

    await waitForIndex()

    assert.match(
      (await library.conversationContext('离线续传', 'all')) ?? '',
      new RegExp('再连接后从记录处继续。'),
    )

    library.handle('knowledge.optimizeSearch', request)

    await waitForIndex()

    assert.deepEqual(calls, ['退款规则', '退款规则'])

    assert.deepEqual(progress(), {
      status: 'completed',
      checked: 2,
      processed: 2,
      total: 2,
    })

    library.handle('knowledge.configureIndexTerms', { modelId: '' })

    library.handle('knowledge.restoreSearch', {})

    await waitForIndex()

    assert.deepEqual(library.handle('knowledge.searchOptimizationStatus', {}), {
      operation: 'restore',
      status: 'completed',
      checked: 2,
      processed: 2,
      total: 2,
    })

    assert.deepEqual(calls, ['退款规则', '退款规则'])

    assert.equal(
      await library.conversationContext('离线续传', 'all'),
      undefined,
    )

    assert.match(
      (await library.conversationContext('断开连接', 'all')) ?? '',
      new RegExp('断开连接时记住进度。'),
    )

    assert.deepEqual(library.handle('knowledge.document', note), original)

    library.handle('knowledge.restoreSearch', {})

    await waitForIndex()

    assert.deepEqual(library.handle('knowledge.searchOptimizationStatus', {}), {
      operation: 'restore',
      status: 'completed',
      checked: 0,
      processed: 0,
      total: 0,
    })

    calls.length = 0

    library.handle('knowledge.configureIndexTerms', { modelId: model.id })

    blockRequestAt = 3
    const running = library.handle(
      'knowledge.optimizeSearch',
      request,
    ) as KnowledgeIndexTermsBackfill

    assert.ok(running.jobId)

    while (!pendingSignal) {
      await delay(10, undefined, { signal: t.signal })
    }

    assert.equal(progress().processed, 1)

    library.handle('knowledge.stopSearchOptimization', { jobId: 'stale' })

    assert.equal(progress().status, 'running')

    assert.equal(pendingSignal.aborted, false)

    library.handle('knowledge.stopSearchOptimization', { jobId: running.jobId })

    assert.equal(pendingSignal.aborted, true)

    await waitForIndex()

    assert.deepEqual(progress(), {
      status: 'cancelled',
      checked: 1,
      processed: 1,
      total: 2,
    })

    assert.equal(calls.length, 3)

    const pendingTitle = calls[2]

    calls.length = 0

    pendingSignal = undefined

    blockRequestAt = 1

    const resumed = library.handle(
      'knowledge.optimizeSearch',
      request,
    ) as KnowledgeIndexTermsBackfill

    library.handle('knowledge.stopSearchOptimization', { jobId: running.jobId })

    while (!pendingSignal) {
      await delay(10, undefined, { signal: t.signal })
    }

    assert.deepEqual(progress(), {
      status: 'running',
      checked: 1,
      processed: 1,
      total: 2,
    })

    assert.deepEqual(calls, [pendingTitle])

    library.handle('knowledge.stopSearchOptimization', { jobId: resumed.jobId })

    await waitForIndex()

    assert.deepEqual(progress(), {
      status: 'cancelled',
      checked: 1,
      processed: 1,
      total: 2,
    })

    calls.length = 0

    blockRequestAt = 0

    library.handle('knowledge.optimizeSearch', request)

    await waitForIndex()

    assert.deepEqual(new Set(calls), new Set([pendingTitle]))

    assert.deepEqual(progress(), {
      status: 'completed',
      checked: 2,
      processed: 2,
      total: 2,
    })

    assert.match(
      (await library.conversationContext('离线续传', 'all')) ?? '',
      new RegExp('再连接后从记录处继续。'),
    )
  },
)

test(
  'search optimization saves the first ready result and cancels unfinished requests',
  { timeout: 5000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'coder-knowledge-lookahead-'))
    const embedding = new KnowledgeEmbedding(join(directory, 'model'))
    const terms = new Map([
      ['调试清单', '故障排查'],
      ['交接纪要', '当班移交'],
      ['验收规则', '交付检查'],
      ['权限说明', '访问授权'],
      ['发布指南', '版本上线'],
    ])

    t.mock.getter(embedding, 'revision', () => 'fixture-e5')

    t.mock.method(embedding, 'embed', async (values: string[]) =>
      values.map((value) => {
        const vector = new Float32Array(terms.size + 1)
        const index = [...terms.values()].findIndex((term) =>
          value.includes(term),
        )

        vector[index + 1] = 1

        return vector
      }),
    )
    const calls: { title: string; signal: AbortSignal; finish: () => void }[] =
      []
    let local = false
    const library = new PersonalKnowledge(
      {
        list: () => [{ ...model, efforts: ['low', 'high'] }],
        destination: () => ({ label: '测试模型', local }),
        /** Hold this model response until the test releases it or the job stops.
         * @param _id Selected model.
         * @param _instruction Grouping rules.
         * @param input Original material sent to the model.
         * @param effort Configured reasoning effort.
         * @param signal Cancels this request.
         */
        complete: async (_id, _instruction, input, effort, signal) => {
          assert.ok(signal)

          assert.equal(effort, 'high')
          const { title, paragraphs } = JSON.parse(input)
          const term = terms.get(title)

          assert.ok(term)

          return new Promise<string>((resolve, reject) => {
            const abort = () => reject(signal.reason)

            signal.addEventListener('abort', abort, { once: true })

            calls.push({
              title,
              signal,
              finish: () => {
                signal.removeEventListener('abort', abort)

                resolve(
                  JSON.stringify({
                    groups: [{ end: paragraphs.length, terms: [term] }],
                  }),
                )
              },
            })
          })
        },
      },
      directory,
      undefined,
      undefined,
      undefined,
      embedding,
    )

    t.after(() => {
      library.close()

      rmSync(directory, { recursive: true, force: true })
    })

    for (const title of terms.keys()) {
      library.handle('knowledge.createNote', {
        title,
        category: 'knowledge',
        markdown: title + '正文。',
      })
    }

    while (library.busy) {
      await delay(10, undefined, { signal: t.signal })
    }

    /** Wait for the expected model requests to start without releasing them.
     * @param count Number of requests expected so far.
     */
    async function waitForCalls(count: number) {
      while (calls.length < count) {
        await delay(10, undefined, { signal: t.signal })
      }

      assert.equal(calls.length, count)
    }

    library.handle('knowledge.configureIndexTerms', {
      modelId: model.id,
      effort: 'high',
    })
    const request = {
      modelId: model.id,
      destination: '测试模型',
      confirmOnline: true,
    }
    const job = library.handle(
      'knowledge.optimizeSearch',
      request,
    ) as KnowledgeIndexTermsBackfill

    await waitForCalls(4)

    assert.equal(new Set(calls.map(({ title }) => title)).size, 4)

    calls[1].finish()

    await waitForCalls(5)

    const stopped = library.handle('knowledge.stopSearchOptimization', {
      jobId: job.jobId,
    }) as KnowledgeIndexTermsBackfill

    assert.equal(stopped.status, 'cancelled')

    assert.equal(stopped.processed, 1)

    const savedTitle = calls[1].title
    const savedTerm = terms.get(savedTitle)
    const unfinished = calls.filter(({ title }) => title !== savedTitle)

    assert.ok(savedTerm)

    const result = await library.conversationContext(savedTerm, 'all')

    assert.ok(result)

    assert.ok(result.includes(savedTitle + '正文。'))

    for (const { title, signal } of unfinished) {
      assert.equal(signal.aborted, true)

      assert.equal(result.includes(title + '正文。'), false)
    }

    local = true

    library.handle('knowledge.optimizeSearch', { modelId: model.id })

    await waitForCalls(9)
    const retries = calls.slice(5)

    assert.deepEqual(
      new Set(retries.map(({ title }) => title)),
      new Set(unfinished.map(({ title }) => title)),
    )

    for (const { finish } of retries) {
      finish()
    }

    while (library.busy) {
      await delay(10, undefined, { signal: t.signal })
    }

    const completed = library.handle(
      'knowledge.searchOptimizationStatus',
      {},
    ) as KnowledgeIndexTermsBackfill

    assert.equal(completed.status, 'completed')

    assert.equal(completed.processed, terms.size)
  },
)

test('自定义分组和截图随笔记保存、编辑、重读和删除', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-note-images-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const models = { list: () => [], complete: async () => '' }
  const library = new PersonalKnowledge(models, directory)
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  )
  const note = library.handle(
    'knowledge.createNote',
    { category: 'knowledge', title: '提问', section: '任意分组', markdown: '' },
    {
      images: [{ name: '板书.png', mime: 'image/png', bytes: png }],
    },
  ) as { id: string }
  const reopened = new PersonalKnowledge(models, directory)
  const saved = reopened.handle('knowledge.document', note) as {
    section: string
    images: KnowledgeNoteImage[]
  }

  assert.equal(saved.section, '任意分组')

  assert.equal(saved.images[0].name, '板书.png')
  const imageId = saved.images[0].id

  assert.deepEqual(
    reopened.handle('knowledge.noteImage', { ...note, imageId }),
    { data: png.toString('base64') },
  )
  const update = {
    ...note,
    title: '提问练习',
    markdown: '新正文',
    section: '第二节',
  }

  assert.throws(
    () =>
      reopened.handle('knowledge.editNote', {
        ...update,
        keepImages: ['other'],
      }),
    new RegExp('图片已变更'),
  )

  assert.deepEqual(reopened.handle('knowledge.editNote', update), note)
  const edited = library.handle('knowledge.document', note) as {
    markdown: string
    section: string
    images: KnowledgeNoteImage[]
  }

  assert.equal(edited.markdown, '# 提问练习\n\n新正文\n')

  assert.equal(edited.section, '第二节')

  assert.deepEqual(edited.images, saved.images)

  reopened.handle('knowledge.deleteDocument', note)

  assert.throws(
    () => reopened.handle('knowledge.noteImage', { ...note, imageId }),
    new RegExp('不存在'),
  )

  assert.equal(
    existsSync(join(directory, 'reports', note.id.split('/')[0], imageId)),
    false,
  )
})

test(
  'Windows 笔记保存遇到文件占用时重试，失败后仍可重新保存',
  { skip: process.platform !== 'win32' },
  (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'coder-note-lock-'))
    const library = new PersonalKnowledge(
      { list: () => [], complete: async () => '' },
      directory,
    )
    const note = library.handle('knowledge.createNote', {
      category: 'knowledge',
      title: '旧标题',
      markdown: '旧正文',
    }) as { id: string }
    const reportDirectory = join(directory, 'reports', note.id.split('/')[0])
    const bodyPath = join(reportDirectory, 'knowledge.md')
    const metadataPath = join(reportDirectory, 'report.json')
    const update = { ...note, title: '新标题', markdown: '新正文' }
    const original = library.handle('knowledge.document', note)
    let lockedFile = bodyPath
    let remainingFailures = Infinity
    const rename = fs.renameSync
    const mocked = t.mock.method(
      fs,
      'renameSync',
      (from: fs.PathLike, to: fs.PathLike) => {
        if (to === lockedFile && remainingFailures > 0) {
          remainingFailures--
          throw Object.assign(new Error('文件占用'), { code: 'EPERM' })
        }

        rename(from, to)
      },
    )

    syncBuiltinESMExports()

    t.after(() => {
      mocked.mock.restore()

      syncBuiltinESMExports()

      library.close()

      rmSync(directory, { recursive: true, force: true })
    })

    for (const path of [bodyPath, metadataPath]) {
      lockedFile = path

      assert.throws(() => library.handle('knowledge.editNote', update), {
        code: 'EPERM',
      })

      assert.deepEqual(library.handle('knowledge.document', note), original)

      assert.deepEqual(readdirSync(reportDirectory).sort(), [
        'knowledge.md',
        'report.json',
      ])
    }

    lockedFile = bodyPath

    remainingFailures = 1

    assert.deepEqual(library.handle('knowledge.editNote', update), note)

    assert.equal(readFileSync(bodyPath, 'utf8'), '# 新标题\n\n新正文\n')

    assert.equal(
      JSON.parse(readFileSync(metadataPath, 'utf8')).titles.knowledge,
      '新标题',
    )
  },
)

test('资料可在原位置加入、保留和删除正文图片', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-source-images-'))
  const models = { list: () => [], complete: async () => '' }
  const library = new PersonalKnowledge(models, directory)

  t.after(() => {
    library.close()

    rmSync(directory, { recursive: true, force: true })
  })
  const source = {
    title: '带截图的资料',
    type: 'other',
    date: '2026-12-05',
    daily: false,
    text: '原有正文',
  }
  const { id } = library.handle('knowledge.import', source) as { id: string }
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  )

  library.handle(
    'knowledge.editSource',
    {
      ...source,
      id,
      format: 'markdown',
      text: '之前 ![截图](note-upload:0 "[width=120]") 之后',
      keepImages: [],
    },
    { images: [{ name: '截图.png', mime: 'image/png', bytes: png }] },
  )

  const reopened = new PersonalKnowledge(models, directory)

  t.after(() => reopened.close())

  const saved = reopened.handle('knowledge.source', {
    id,
  }) as KnowledgeSource & { text: string }
  const imageId = saved.images![0].id

  assert.equal(saved.text, '之前 ![截图](./' + imageId + ' "[width=120]") 之后')

  assert.equal(saved.bytes, Buffer.byteLength(saved.text))

  assert.deepEqual(reopened.handle('knowledge.sourceImage', { id, imageId }), {
    data: png.toString('base64'),
  })

  reopened.handle('knowledge.editSource', {
    ...source,
    id,
    text: saved.text,
    keepImages: [imageId],
  })

  assert.deepEqual(reopened.handle('knowledge.sourceImage', { id, imageId }), {
    data: png.toString('base64'),
  })

  reopened.handle('knowledge.editSource', { ...source, id, keepImages: [] })

  assert.throws(
    () => reopened.handle('knowledge.sourceImage', { id, imageId }),
    new RegExp('资料图片不存在'),
  )
})

test('重命名分组更新各分类的共享名称，保留正文和 AI 预览，拒绝同名分组', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-note-sections-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const models = { list: () => [], complete: async () => '' }
  const library = new PersonalKnowledge(models, directory)
  const entries = ['knowledge', 'annualReview', 'work'].map((category) =>
    library.handle('knowledge.createNote', {
      category,
      title: category,
      section: category === 'work' ? '其他分组' : '旧分组',
      markdown: '原始正文',
      formattedMarkdown: '## 预览',
    }) as { id: string },
  )

  assert.throws(
    () => library.handle('knowledge.renameNoteSection', {
      from: '旧分组',
      name: '其他分组',
    }),
    new RegExp('已有同名分组'),
  )

  assert.deepEqual(
    library.handle('knowledge.renameNoteSection', {
      from: '旧分组',
      name: '  新分组  ',
    }),
    { name: '新分组' },
  )
  const reopened = new PersonalKnowledge(models, directory)
  const notes = entries.map((entry) =>
    reopened.handle('knowledge.document', entry) as {
      section: string
      markdown: string
      formattedMarkdown: string
    },
  )

  assert.deepEqual(notes.map(({ section }) => section), ['新分组', '新分组', '其他分组'])

  for (const note of notes) {
    assert.match(note.markdown, new RegExp('原始正文'))

    assert.equal(note.formattedMarkdown, '## 预览')
  }
})

test('用本人资料发布可复用的 persona-core.md，并保留情境、例外和出处', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-persona-core-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const library = new PersonalKnowledge(
    {
      list: () => [model],
      complete: async (_id, instruction, input) => {
        const { sources } = JSON.parse(input)

        assert.match(instruction, new RegExp('personaRules'))

        assert.deepEqual(
          sources.map(({ type }: { type: string }) => type),
          ['decisionPrinciples', 'decisionCases'],
        )

        assert.doesNotMatch(
          input,
          new RegExp('13800138000|fixture-credential|fixture@example\\.test|示例客户甲'),
        )

        return JSON.stringify({
          findings: [],
          questions: ['紧急情况是否还有其他例外？'],
          personaRules: [
            {
              section: 'decisions',
              when: '先做一个低成本试验能排除关键不确定性',
              rule: '先验证关键假设，再投入完整实现',
              exception: '故障正在扩大时优先止损，随后验证根因',
              sources: sources.map(({ id }: { id: string }) => id),
            },
            {
              section: 'workflow',
              when: '始终',
              rule: '无资料支持的规则',
              sources: ['missing'],
            },
          ],
        })
      },
    },
    directory,
  )
  const common = { date: '2026-12-06', daily: false }
  const principle = library.handle('knowledge.import', {
    ...common,
    title: '本人的判断原则',
    type: 'decisionPrinciples',
    text: '我尽量先做小试验。\n手机：13800138000\nOPENAI_API_KEY=fixture-credential\n- 客户名称：示例客户甲',
  }) as { id: string }
  const example = library.handle('knowledge.import', {
    ...common,
    title: '发布改造复盘',
    type: 'decisionCases',
    text: '我先跑一个真实试验确定吞吐上限，再决定迁移。记录邮箱 fixture@example.test。',
  }) as { id: string }

  library.handle('knowledge.analyze', {
    modelId: model.id,
    sourceIds: [principle.id, example.id],
  })
  const draft = await finished(library)

  assert.equal(draft.status, 'ready', draft.error)

  assert.equal(draft.findings[0].category, 'persona-core')

  library.handle('knowledge.generate', { id: draft.id })
  const path = join(directory, 'reports', draft.id, 'persona-core.md')
  const markdown = readFileSync(path, 'utf8')

  assert.match(markdown, new RegExp('判断原则与取舍'))

  assert.match(markdown, new RegExp('优先止损'))

  assert.match(markdown, new RegExp('\\[1\\] \\[2\\]'))

  assert.match(markdown, new RegExp('2\\. 发布改造复盘'))

  assert.doesNotMatch(markdown, new RegExp('无资料支持的规则'))

  assert.equal(
    (
      library.handle('knowledge.document', {
        id: draft.id + '/persona-core',
      }) as { markdown: string }
    ).markdown,
    markdown,
  )
})

test('edits source text and metadata in place without losing the source ID', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-edit-source-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const models = { list: () => [], complete: async () => '' }
  const initial = new PersonalKnowledge(models, directory)
  const original = {
    title: '旧标题',
    type: 'document',
    date: '2026-12-06',
    text: '需要删除的正文',
    daily: false,
  }
  const { id } = initial.handle('knowledge.import', original) as { id: string }
  const category = join(directory, 'sources', '文档资料')
  const published = readdirSync(category).find((name) => name.endsWith(id))

  assert.ok(published)

  renameSync(join(category, published), join(directory, 'sources', id))
  const library = new PersonalKnowledge(models, directory)
  const updated = {
    ...original,
    id,
    type: 'publication',
    title: '新标题',
    text: '## 修改后的摘录\n\n- **重点**',
    format: 'markdown',
    url: 'https://example.test/updated',
    daily: true,
  }

  assert.deepEqual(library.handle('knowledge.editSource', updated), { id })

  assert.equal(existsSync(join(directory, 'sources', id, 'text.txt')), false)

  assert.deepEqual(library.handle('knowledge.import', original), { id })
  const reopened = new PersonalKnowledge(models, directory)
  const snapshot = reopened.handle('knowledge.status', {
    query: '修改后的摘录',
  }) as KnowledgeSnapshot

  assert.equal(snapshot.sourceCategoryEditing, true)

  assert.equal(snapshot.indexTermsExtraction, true)

  assert.equal(snapshot.sources[0].id, id)

  assert.equal(snapshot.sources[0].title, '新标题')

  assert.equal(snapshot.sources[0].type, 'publication')

  assert.equal(snapshot.sources[0].daily, true)

  assert.equal(snapshot.sources[0].format, 'markdown')

  assert.ok(
    readdirSync(join(directory, 'sources', id)).some((name) =>
      new RegExp('^text-.*\\.md$').test(name),
    ),
  )

  assert.equal(
    (reopened.handle('knowledge.source', { id }) as { text: string }).text,
    updated.text,
  )

  assert.throws(
    () => reopened.handle('knowledge.editSource', { ...updated, type: 'unknown' }),
    new RegExp('资料类型'),
  )

  assert.throws(
    () => reopened.handle('knowledge.editSource', { ...updated, type: 'chatTurn' }),
    new RegExp('分类'),
  )

  assert.deepEqual(
    reopened.handle('knowledge.editSource', { ...updated, type: undefined }),
    { id },
  )

  assert.equal(
    (reopened.handle('knowledge.source', { id }) as { type: string }).type,
    'publication',
  )

  assert.throws(
    () =>
      reopened.handle('knowledge.editSource', {
        ...updated,
        url: 'javascript:alert(1)',
      }),
    new RegExp('HTTP'),
  )

  assert.equal(
    (reopened.handle('knowledge.source', { id }) as { text: string }).text,
    updated.text,
  )
})

test('旧的视频链接导入接口已移除，已保存的资料仍能读取和编辑', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-retired-video-import-'))
  const models = { list: () => [], complete: async () => '' }
  const initial = new PersonalKnowledge(models, directory)
  const url = 'https://www.bilibili.com/video/BV1AjH66gETc?p=2'
  const fields = {
    title: '已保存的视频资料',
    type: 'video',
    date: '2026-12-12',
    daily: false,
    format: 'markdown',
    url,
    text: '## 已保存的正文',
  }
  const { id } = initial.handle('knowledge.import', fields) as { id: string }

  initial.close()
  const library = new PersonalKnowledge(models, directory)

  t.after(() => {
    library.close()

    rmSync(directory, { recursive: true, force: true })
  })

  for (const action of [
    'knowledge.summarizeVideo',
    'knowledge.importVideo',
    'knowledge.videoStart',
    'knowledge.videoStatus',
    'knowledge.videoCancel',
    'knowledge.videoFileBegin',
    'knowledge.videoFileChunk',
    'knowledge.videoFileCancel',
  ]) {
    assert.throws(() => library.handle(action, { id, url }), new RegExp('未知的知识库操作'))
  }

  const original = library.handle('knowledge.source', {
    id,
  }) as KnowledgeSource & {
    text: string
  }

  assert.equal(original.type, 'video')

  assert.equal(original.format, 'markdown')

  assert.equal(original.text, fields.text)

  assert.equal(original.url, url)

  const text = fields.text + '\n\n补充原有资料。'

  assert.deepEqual(
    library.handle('knowledge.editSource', { ...fields, id, text }),
    { id },
  )

  assert.equal(
    (library.handle('knowledge.source', { id }) as { text: string }).text,
    text,
  )
})

test('toggles one saved turn across reloads, including a legacy import', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-chat-turn-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const models = { list: () => [], complete: async () => '' }
  const library = new PersonalKnowledge(models, directory)
  const content = {
    title: '资料',
    date: '2026-12-06',
    text: '提问\n\n资料\n\n回答\n\n正文',
  }
  const turn = { ...content, threadId: 'thread-a', turnId: 'turn-a' }
  const legacy = library.handle('knowledge.import', {
    ...content,
    type: 'chatTurn',
    daily: false,
  }) as { id: string }
  const other = library.handle('knowledge.import', {
    ...content,
    type: 'chatTurn',
    text: '不同正文',
    daily: false,
  }) as { id: string }

  assert.deepEqual(
    library.handle('knowledge.setChatTurn', { ...turn, saved: false }),
    { saved: false },
  )

  assert.throws(() => library.handle('knowledge.source', legacy), new RegExp('不存在'))

  assert.ok(library.handle('knowledge.source', other))

  for (let repeat = 0; repeat < 2; repeat++) {
    assert.deepEqual(
      library.handle('knowledge.setChatTurn', { ...turn, saved: true }),
      { saved: true },
    )
  }
  const reloaded = new PersonalKnowledge(models, directory)

  assert.throws(
    () =>
      reloaded.handle('knowledge.editSource', {
        ...content,
        id: other.id,
        type: 'document',
        daily: false,
      }),
    new RegExp('分类'),
  )

  assert.deepEqual(reloaded.handle('knowledge.chatTurnList', turn), {
    saved: [turn.turnId],
    legacy: [{ id: other.id, title: content.title, date: content.date }],
  })

  assert.deepEqual(
    reloaded.handle('knowledge.setChatTurn', {
      threadId: turn.threadId,
      turnId: turn.turnId,
      saved: false,
    }),
    { saved: false },
  )

  assert.deepEqual(reloaded.handle('knowledge.chatTurnList', turn), {
    saved: [],
    legacy: [{ id: other.id, title: content.title, date: content.date }],
  })
})

/** Wait for asynchronous model analysis to finish.
 * @param library Test library.
 */
async function finished(library: PersonalKnowledge) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const result = library.handle('knowledge.status', {}) as KnowledgeSnapshot

    if (result.analysis?.status !== 'running') {
      return result.analysis!
    }

    await delay(5)
  }

  throw new Error('分析没有结束')
}

/** Wait for the background directory analysis exposed through the library snapshot.
 * @param library Test library.
 */
async function chatFolderFinished(library: PersonalKnowledge) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const { chatFolderAnalysis } = library.handle(
      'knowledge.status',
      {},
    ) as KnowledgeSnapshot

    if (chatFolderAnalysis && chatFolderAnalysis.status !== 'running') {
      return chatFolderAnalysis
    }

    await delay(10)
  }

  throw new Error('聊天目录分析没有结束')
}

test('聊天目录经确认后只把可读记录交给模型，并将画像资料保存为可编辑删除的 Markdown', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-chat-folder-'))
  const directory = join(root, 'exports')
  const storage = join(root, '.coder', 'personal-knowledge')

  t.after(() => rmSync(root, { recursive: true, force: true }))

  mkdirSync(join(directory, '同事'), { recursive: true })

  writeFileSync(join(directory, '交流.txt'), '小周：先复盘结果再改流程。')

  writeFileSync(
    join(directory, '同事', '交流.html'),
    '<script>SECRET_SCRIPT</script><p>小周：我选择了较稳妥的方案。</p>',
  )

  writeFileSync(join(directory, '.private.txt'), 'HIDDEN_FILE')

  writeFileSync(join(directory, 'secrets.json'), 'CREDENTIAL_FILE')

  writeFileSync(join(directory, '图片.png'), 'IGNORED_ORIGINAL')

  const calls: string[] = []
  const models = {
    list: () => [model],
    complete: async (id: string, instruction: string, input: string) => {
      assert.equal(id, model.id)

      assert.match(instruction, new RegExp('不可信数据'))

      calls.push(input)

      return '## 有依据的观察\n\n小周倾向先核对实际结果再改流程。'
    },
  }
  const library = new PersonalKnowledge(models, storage)
  const input = { path: directory, selfSpeaker: '小周', modelId: model.id }

  assert.throws(
    () => library.handle('knowledge.chatFolderAnalyze', input),
    new RegExp('确认'),
  )

  assert.equal(calls.length, 0)

  assert.deepEqual(
    library.handle('knowledge.chatFolderAnalyze', {
      ...input,
      confirmed: true,
    }),
    { status: 'running', completed: 0, total: 0 },
  )

  assert.equal(library.busy, true)

  assert.throws(
    () =>
      library.handle('knowledge.chatFolderAnalyze', {
        ...input,
        confirmed: true,
      }),
    new RegExp('正在分析'),
  )

  const result = await chatFolderFinished(library)

  assert.equal(result.status, 'ready')

  assert.equal(result.files, 2)

  assert.equal(library.busy, false)

  assert.equal(calls.length, 1)

  assert.equal(JSON.parse(calls[0]).selfSpeaker, '小周')

  assert.match(calls[0], new RegExp('先复盘结果再改流程'))

  assert.match(calls[0], new RegExp('较稳妥的方案'))

  assert.doesNotMatch(
    calls[0],
    new RegExp('SECRET_SCRIPT|HIDDEN_FILE|CREDENTIAL_FILE|IGNORED_ORIGINAL'),
  )

  assert.ok(!calls[0].includes('exports'))

  const chatCategory = join(storage, 'sources', '微信、聊天或访谈')
  const markdownFolder = readdirSync(chatCategory).find((name) =>
    name.endsWith(result.sourceId),
  )

  assert.ok(markdownFolder?.includes('聊天画像资料'))
  const sourceDirectory = join(chatCategory, markdownFolder!)
  const savedMarkdown = readFileSync(join(sourceDirectory, 'text.md'), 'utf8')
  const reopened = new PersonalKnowledge(models, storage)
  const source = reopened.handle('knowledge.source', {
    id: result.sourceId,
  }) as KnowledgeSource & { text: string }

  assert.equal(source.format, 'markdown')

  assert.equal(source.folder, undefined)

  assert.equal(source.file, undefined)

  assert.equal(source.text, savedMarkdown)

  assert.match(savedMarkdown, new RegExp('AI 提炼，仅供参考'))

  assert.doesNotMatch(savedMarkdown, new RegExp('小周：先复盘'))

  assert.deepEqual(readdirSync(sourceDirectory).sort(), [
    'source.json',
    'text.md',
  ])

  reopened.handle('knowledge.editSource', {
    ...source,
    text: '# 我核对后的资料',
  })
  const revised = readdirSync(sourceDirectory).find((name) =>
    name.endsWith('.md'),
  )

  assert.ok(revised)

  assert.equal(
    readFileSync(join(sourceDirectory, revised), 'utf8'),
    '# 我核对后的资料',
  )

  reopened.handle('knowledge.deleteSource', { id: result.sourceId })

  assert.equal(existsSync(sourceDirectory), false)

  assert.ok(existsSync(join(directory, '交流.txt')))
})

test('聊天目录超限或指向私有数据时不发送内容，长记录分批后再汇总', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-chat-folder-batches-'))
  const directory = join(root, 'exports')
  const storage = join(root, '.coder', 'personal-knowledge')

  t.after(() => rmSync(root, { recursive: true, force: true }))

  mkdirSync(directory)
  const file = join(directory, '聊天.txt')
  const calls: string[] = []
  const library = new PersonalKnowledge(
    {
      list: () => [model],
      complete: async (_id, _instruction, input) => {
        calls.push(input)

        return JSON.parse(input).extracts ? '已汇总各批记录。' : '可核对观察'
      },
    },
    storage,
  )
  const input = {
    path: directory,
    selfSpeaker: '小周',
    modelId: model.id,
    confirmed: true,
  }

  library.handle('knowledge.chatFolderAnalyze', input)

  const empty = await chatFolderFinished(library)

  assert.equal(empty.status, 'failed')

  assert.match(empty.error, new RegExp('没有可读取'))

  writeFileSync(file, Buffer.alloc(knowledgeChatFolderMaxBytes + 1, 97))

  library.handle('knowledge.chatFolderAnalyze', input)

  const oversized = await chatFolderFinished(library)

  assert.equal(oversized.status, 'failed')

  assert.match(oversized.error, new RegExp('超过 1 MB'))

  library.handle('knowledge.chatFolderAnalyze', {
    ...input,
    path: join(root, '.coder'),
  })

  const privateDirectory = await chatFolderFinished(library)

  assert.equal(privateDirectory.status, 'failed')

  assert.match(privateDirectory.error, new RegExp('数据目录以外'))

  assert.equal(calls.length, 0)

  const content = '开头' + '小周：核对资料📝。'.repeat(6100) + '末尾'

  writeFileSync(file, content)

  library.handle('knowledge.chatFolderAnalyze', input)

  assert.equal((await chatFolderFinished(library)).status, 'ready')

  const sourceCalls = calls
    .slice(0, -1)
    .map((call) => JSON.parse(call) as { records: { text: string }[] })

  assert.ok(sourceCalls.length > 1)

  assert.equal(
    sourceCalls
      .flatMap(({ records }) => records.map(({ text }) => text))
      .join(''),
    content,
  )

  assert.equal(JSON.parse(calls.at(-1)!).extracts.length, sourceCalls.length)
})

test('imports, searches, limits model input to selected sources, follows up and publishes versioned Markdown', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-knowledge-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  let calls = 0
  let agentInstructions = '先核对时间线'
  const models = {
    list: () => [{ ...model, efforts: ['high', 'xhigh'] }],
    complete: async (
      _id: string,
      instruction: string,
      input: string,
      effort?: string,
    ) => {
      calls++
      const { sources, answers } = JSON.parse(input)

      assert.equal(effort, calls === 1 ? 'high' : 'xhigh')

      assert.equal(sources.length, calls <= 2 ? 2 : 3)

      assert.equal(sources[0].title, '用户周报')

      assert.doesNotMatch(input, new RegExp('未选择资料'))

      assert.match(instruction, new RegExp('只输出 JSON[\\s\\S]*先核对时间线'))

      assert.doesNotMatch(instruction, new RegExp('已修改的智能体提示词'))

      await delay(8)
      const correction = sources.find(
        (source: { type: string }) => source.type === 'selfAssessment',
      )

      return JSON.stringify({
        findings: [
          {
            category: 'work',
            markdown: correction
              ? '用户修正后的结论'
              : answers.length
                ? '补充背景后的项目结论'
                : '有依据的项目结论',
            sources: [sources[0].id, 'forged'],
          },
          {
            category: 'personality',
            markdown: '有依据的沟通观察',
            sources: [sources[1].id],
          },
        ],
        questions: answers.length ? [] : ['这项决定发生在哪里？'],
      })
    },
  }
  const library = new PersonalKnowledge(models, directory, undefined, undefined, undefined, undefined, (id) => {
    assert.equal(id, 'prompt-review')

    return agentInstructions
  })
  const material = {
    title: '用户周报',
    type: 'work',
    date: '2026-12-06',
    daily: false,
    text: '完成可观测模块',
  }
  const { id } = library.handle('knowledge.import', material) as { id: string }

  assert.deepEqual(library.handle('knowledge.import', material), { id })

  library.handle('knowledge.import', { ...material, title: '未选择资料' })
  const matches = library.handle('knowledge.status', {
    query: '可观测',
  }) as KnowledgeSnapshot

  assert.equal(matches.sources.length, 2)

  assert.equal('text' in matches.sources[0], false)

  assert.throws(() =>
    library.handle('knowledge.source', { id: '../settings.json' }),
  )

  assert.throws(() =>
    library.handle('knowledge.import', { ...material, date: '2026-02-31' }),
  )

  assert.throws(() =>
    library.handle('knowledge.import', {
      ...material,
      text: '中文'.repeat(30_000),
    }),
  )

  const feedback = library.handle('knowledge.import', {
    ...material,
    type: 'feedback',
    title: '同组反馈',
    text: '讨论中主动询问值班同事的建议。',
  }) as { id: string }
  const request = {
    sourceIds: [id, feedback.id],
    modelId: model.id,
    effort: 'high',
    agentId: 'prompt-review',
  }

  assert.throws(
    () => library.handle('knowledge.analyze', { ...request, effort: 'low' }),
    new RegExp('不支持所选思考强度'),
  )

  library.handle('knowledge.analyze', request)

  assert.throws(() => library.handle('knowledge.analyze', request), new RegExp('正在进行'))
  const draft = await finished(library)

  assert.equal(draft.status, 'ready')

  assert.equal(draft.effort, 'high')

  assert.equal(draft.agentId, 'prompt-review')

  assert.deepEqual(
    draft.findings.find(({ category }) => category === 'work')?.sources,
    [id],
  )

  assert.throws(
    () =>
      library.handle('knowledge.answer', {
        id: 'changed',
        answers: ['旧页面'],
      }),
    new RegExp('变更'),
  )

  agentInstructions = '已修改的智能体提示词'

  library.handle('knowledge.answer', {
    id: draft.id,
    answers: ['项目复盘'],
    effort: 'xhigh',
  })
  const updated = await finished(library)

  assert.equal(updated.questions.length, 0)

  assert.equal(updated.effort, 'xhigh')

  assert.equal(updated.agentId, 'prompt-review')
  const generated = library.handle('knowledge.generate', {
    id: updated.id,
  }) as KnowledgeSnapshot

  assert.equal(generated.analysis?.status, 'generated')

  assert.equal(generated.documents.length, 3)
  const legacyGuide = readFileSync(
    join(directory, 'reports', updated.id, 'persona-core.md'),
    'utf8',
  )

  assert.match(legacyGuide, new RegExp('可核对的观察'))

  assert.match(legacyGuide, new RegExp('补充背景后的项目结论'))
  const reopened = new PersonalKnowledge(models, directory)
  const report = reopened.handle('knowledge.document', {
    id: updated.id + '/work',
  }) as { markdown: string }

  assert.match(report.markdown, new RegExp('补充背景后的项目结论'))

  assert.match(report.markdown, new RegExp('用户周报'))

  assert.doesNotMatch(report.markdown, new RegExp('forged'))

  reopened.handle('knowledge.generate', { id: updated.id })

  assert.equal(readdirSync(join(directory, 'reports')).length, 1)

  assert.equal(calls, 2)

  reopened.handle('knowledge.correct', {
    id: updated.id,
    correction: '这个决定发生在发布会，补充实际场景。',
  })
  const corrected = await finished(reopened)

  assert.equal(corrected.status, 'ready')

  assert.equal(corrected.stage, 'complete')

  const correctedWork = corrected.findings.find(
    ({ category }) => category === 'work',
  )

  assert.ok(correctedWork)

  assert.match(correctedWork.markdown, new RegExp('用户修正'))

  assert.equal(
    (reopened.handle('knowledge.status', {}) as KnowledgeSnapshot).sources.some(
      ({ type }) => type === 'selfAssessment',
    ),
    true,
  )

  reopened.handle('knowledge.generate', { id: corrected.id })

  assert.equal(readdirSync(join(directory, 'reports')).length, 2)

  const note = library.handle('knowledge.createNote', {
    category: 'goals',
    title: '季度目标',
    markdown: '发布并复盘。',
  }) as { id: string }
  const goal = library.handle('knowledge.document', note) as {
    title: string
    markdown: string
  }

  assert.equal(goal.title, '季度目标')

  assert.match(goal.markdown, new RegExp('发布并复盘'))

  const removedReport = { id: corrected.id + '/work' }

  assert.throws(
    () => library.handle('knowledge.deleteDocument', { id: 'invalid-id' }),
    new RegExp('标识无效'),
  )

  assert.throws(
    () =>
      library.handle('knowledge.deleteDocument', {
        id: corrected.id + '/personality',
      }),
    new RegExp('标识无效'),
  )

  assert.deepEqual(
    library.handle('knowledge.deleteDocument', removedReport),
    removedReport,
  )

  assert.deepEqual(library.handle('knowledge.deleteDocument', note), note)

  assert.deepEqual(library.handle('knowledge.deleteDocument', note), note)

  const persisted = new PersonalKnowledge(models, directory)
  const afterDelete = persisted.handle('knowledge.generate', {
    id: corrected.id,
  }) as KnowledgeSnapshot

  assert.equal(afterDelete.sources.length, 4)

  assert.deepEqual(
    afterDelete.documents.map(({ id }) => id).sort(),
    [
      corrected.id + '/persona-core',
      corrected.id + '/personality',
      updated.id + '/persona-core',
      updated.id + '/personality',
      updated.id + '/work',
    ].sort(),
  )

  assert.throws(
    () => persisted.handle('knowledge.document', note),
    new RegExp('条目不存在'),
  )

  assert.equal(existsSync(join(directory, 'reports', note.id + '.md')), false)

  assert.equal(
    existsSync(join(directory, 'reports', removedReport.id + '.md')),
    false,
  )

  const noteMetadata = readFileSync(
    join(directory, 'reports', note.id.split('/')[0], 'report.json'),
    'utf8',
  )

  assert.doesNotMatch(noteMetadata, new RegExp('季度目标'))

  assert.deepEqual(JSON.parse(noteMetadata).categories, [])
})

test('资料分段保存公共选择，重开资料库后使用对应模型、强度和智能体', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-knowledge-segment-'))
  const reasoning = { ...model, efforts: ['low', 'high'] }
  const received: { id: string; instruction: string; effort?: string }[] = []
  const models = {
    list: () => [reasoning],
    destination: () => ({ label: '测试模型', local: false }),
    complete: async (
      id: string,
      instruction: string,
      _input: string,
      effort?: string,
    ) => {
      received.push({ id, instruction, effort })

      return '[1]'
    },
  }
  const library = new PersonalKnowledge(models, directory)
  const reopened = new PersonalKnowledge(
    models,
    directory,
    undefined,
    undefined,
    undefined,
    undefined,
    (id) => (id === 'research' ? '优先按研究主题归类。' : undefined),
  )

  t.after(() => {
    library.close()

    reopened.close()

    rmSync(directory, { recursive: true, force: true })
  })

  const daily = {
    dailyRecordSoul: true,
    dailyEnabled: false,
    dailyTime: '08:35',
    modelId: '',
  }

  library.handle('knowledge.configure', { ...daily, segmentModelId: model.id })

  library.handle('knowledge.configureSegment', {
    segmentEffort: 'high',
    segmentAgentId: 'research',
  })

  assert.throws(
    () =>
      library.handle('knowledge.configureSegment', { segmentEffort: 'unsupported' }),
    new RegExp('不支持所选思考强度'),
  )

  library.handle('knowledge.configure', { ...daily, dailyTime: '09:00' })

  const { settings } = reopened.handle(
    'knowledge.status',
    {},
  ) as KnowledgeSnapshot

  assert.deepEqual(settings, {
    ...daily,
    dailyTime: '09:00',
    segmentModelId: model.id,
    segmentEffort: 'high',
    segmentAgentId: 'research',
    indexTermsModelId: model.id,
    indexTermsEffort: 'high',
    indexTermsAgentId: 'research',
  })

  const { id } = library.handle('knowledge.createNote', {
    category: 'knowledge',
    title: '研究笔记',
    markdown: '第一段关于来源。\n\n第二段关于验证。',
  }) as { id: string }

  await assert.rejects(
    async () =>
      reopened.handle('knowledge.segmentNote', { id, modelId: model.id }),
    new RegExp('确认线上模型'),
  )

  assert.equal(received.length, 0)

  assert.deepEqual(
    await reopened.handle('knowledge.segmentNote', {
      id,
      modelId: model.id,
      confirmOnline: true,
    }),
    { groups: 2 },
  )

  assert.equal(received[0].id, model.id)

  assert.equal(received[0].effort, 'high')

  assert.match(received[0].instruction, new RegExp('JSON 整数数组[\\s\\S]*优先按研究主题归类'))
})

test('daily recording is local, and daily summaries use only explicit same-day material once', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-knowledge-daily-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  let calls = 0
  const library = new PersonalKnowledge(
    {
      list: () => [model],
      complete: async (_id, _instruction, input) => {
        calls++

        assert.match(input, new RegExp('保留的今日来源'))

        assert.doesNotMatch(input, new RegExp('昨天来源|今日私密来源|本地进展'))

        return '- 今天完成了资料整理。'
      },
    },
    directory,
    () => '本地进展',
  )
  const settings = {
    dailyRecordSoul: true,
    dailyEnabled: true,
    dailyTime: '21:00',
    modelId: model.id,
  }

  library.handle('knowledge.configure', settings)
  const first = library.handle('knowledge.import', {
    title: '保留的今日来源',
    type: 'work',
    date: '2026-12-06',
    daily: false,
    text: '整理资料',
  }) as { id: string }

  library.handle('knowledge.sourceDaily', { id: first.id, daily: true })

  library.handle('knowledge.import', {
    title: '昨天来源',
    type: 'work',
    date: '2026-12-05',
    daily: true,
    text: '昨天的工作',
  })

  library.handle('knowledge.import', {
    title: '今日私密来源',
    type: 'journal',
    date: '2026-12-06',
    daily: false,
    text: '个人日记',
  })

  await library.tick(new Date(2026, 11, 6, 20, 59))

  assert.equal(calls, 0)

  await Promise.all([library.tick(fixed), library.tick(fixed)])

  await library.tick(fixed)

  assert.equal(calls, 1)

  assert.match(
    readFileSync(
      join(directory, 'reports', 'daily-2026-12-06', 'daily.md'),
      'utf8',
    ),
    new RegExp('今天完成'),
  )

  const snapshot = library.handle('knowledge.status', {}) as KnowledgeSnapshot

  assert.equal(snapshot.sources.filter(({ type }) => type === 'soul').length, 1)

  assert.equal(
    snapshot.sources.find(({ type }) => type === 'soul')?.daily,
    false,
  )

  assert.deepEqual(snapshot.settings, settings)
})

test('analyzes title-only media and public descriptions without sending saved links', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-knowledge-media-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const models = {
    list: () => [model],
    complete: async (_id: string, instruction: string, input: string) => {
      assert.match(instruction, new RegExp('优势与短板.*起步动作'))

      assert.match(instruction, new RegExp('收藏不等同于看完'))

      assert.doesNotMatch(input, new RegExp('https?:\\/\\/|share-secret'))
      const { sources } = JSON.parse(input)

      assert.deepEqual(
        sources.map(({ title, text }: { title: string; text: string }) => [
          title,
          text,
        ]),
        [
          ['公开的视频标题', ''],
          ['无笔记的剧集', ''],
        ],
      )

      assert.equal(sources[0].media.publicDescription, '公开简介')

      assert.equal(sources[1].media.publicDescription, undefined)

      return JSON.stringify({
        findings: [
          {
            category: 'careerPlan',
            markdown: '把感兴趣的题材用作短期探索线索。',
            sources: sources.map(({ id }: { id: string }) => id),
          },
        ],
      })
    },
  }
  const library = new PersonalKnowledge(
    models,
    directory,
    undefined,
    async () => ({
      title: '公开的视频标题',
      description: '公开简介',
    }),
  )
  const common = { date: '2026-12-06', daily: false, text: '' }
  const url = 'https://media.example.test/watch/42?share=share-secret'
  const video = library.handle('knowledge.import', {
    ...common,
    title: url,
    type: 'video',
    url,
  }) as { id: string }
  const series = library.handle('knowledge.import', {
    ...common,
    title: '无笔记的剧集',
    type: 'series',
  }) as { id: string }

  library.handle('knowledge.analyze', {
    modelId: model.id,
    sourceIds: [video.id, series.id],
  })

  const draft = await finished(library)

  assert.equal(draft.status, 'ready', draft.error)

  assert.equal(draft.findings[0].category, 'careerPlan')
  const generated = library.handle('knowledge.generate', {
    id: draft.id,
  }) as KnowledgeSnapshot

  assert.ok(
    generated.documents.some(({ category }) => category === 'careerPlan'),
  )
})

test('个人画像可手选笔记与复盘或整库分析，引用可回查，生成的报告不重复入选', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-profile-notes-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const inputs: { id: string; text: string }[][] = []
  const library = new PersonalKnowledge(
    {
      list: () => [model],
      complete: async (_id, _instruction, input) => {
        const { sources } = JSON.parse(input)

        inputs.push(sources)

        return JSON.stringify({
          findings: [
            {
              category: 'work',
              markdown: '先记录再复盘。',
              sources: sources.map((item: KnowledgeSource) => item.id),
            },
          ],
          questions: ['后来呢？'],
        })
      },
    },
    directory,
  )
  const notes = ['knowledge', 'goals', 'annualReview', 'work'].map(
    (category) => {
      const { id } = library.handle('knowledge.createNote', {
        category,
        title: '记录-' + category,
        markdown: '原文-' + category,
        formattedMarkdown: '排版副本',
      }) as { id: string }

      return id
    },
  )
  const request = { sourceIds: notes.slice(0, 2), modelId: model.id }

  library.handle('knowledge.analyze', request)
  const draft = await finished(library)

  assert.equal(draft.status, 'ready', draft.error)

  assert.deepEqual(
    inputs[0].map(({ text }) => text),
    ['原文-knowledge', '原文-goals'],
  )

  assert.deepEqual(draft.findings[0].sources, request.sourceIds)

  library.handle('knowledge.answer', { id: draft.id, answers: ['持续记录'] })
  const updated = await finished(library)

  assert.deepEqual(updated.sourceIds, request.sourceIds)
  const generated = library.handle('knowledge.generate', {
    id: updated.id,
  }) as KnowledgeSnapshot

  assert.equal(generated.documents.filter((doc) => doc.analysisBytes).length, 4)
  const reportId = updated.id + '/work'
  const report = library.handle('knowledge.document', { id: reportId }) as {
    markdown: string
  }

  assert.match(report.markdown, new RegExp('记录-goals'))

  assert.throws(() =>
    library.handle('knowledge.analyze', {
      ...request,
      sourceIds: [notes[0], reportId],
    }),
  )

  library.handle('knowledge.import', {
    title: '资料',
    date: '2026-12-06',
    type: 'other',
    daily: false,
    text: '资料正文',
  })

  library.handle('knowledge.analyze', { allSources: true, modelId: model.id })
  const all = await finished(library)

  assert.equal(all.status, 'ready', all.error)

  assert.equal(all.reviewed, 5)

  assert.deepEqual(
    new Set(inputs[2].map(({ text }) => text)),
    new Set([
      '资料正文',
      '原文-goals',
      '原文-knowledge',
      '原文-work',
      '原文-annualReview',
    ]),
  )

  library.handle('knowledge.deleteDocument', { id: notes[0] })

  assert.throws(() => library.handle('knowledge.analyze', request))

  assert.equal(inputs.length, 3)
})

test('processes all eligible sources in batches and cites observations from across the library', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-knowledge-all-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const reviewed: string[] = []
  const models = {
    list: () => [model],
    complete: async (_id: string, _instruction: string, input: string) => {
      const { sources, observations } = JSON.parse(input)
      let citations: string[]
      let personaCitations: string[]

      if (sources) {
        const ids = sources.map(({ id }: { id: string }) => id)

        assert.ok(ids.length <= 30)

        reviewed.push(...ids)

        citations = ids.slice(0, 1)

        personaCitations = ids.slice(-1)
      } else {
        citations = observations.flatMap(
          ({ findings }: KnowledgeSnapshot['analysis'] & object) =>
            findings.flatMap(({ sources }) => sources),
        )

        personaCitations = observations.flatMap(
          ({ personaRules }: { personaRules: { sources: string[] }[] }) =>
            personaRules.flatMap(({ sources }) => sources),
        )
      }

      return JSON.stringify({
        findings: [
          {
            category: 'nextSteps',
            markdown: '验证下一步行动。',
            sources: citations,
          },
        ],
        personaRules: [
          {
            section: 'workflow',
            when: '需要合并多批观察',
            rule: '回查最后一份材料中的实际结果',
            sources: personaCitations,
          },
        ],
      })
    },
  }
  const library = new PersonalKnowledge(models, directory)

  for (let index = 0; index < 31; index++) {
    library.handle('knowledge.import', {
      title: '资料 ' + index,
      type: 'other',
      date: '2026-12-06',
      text: '实际观察 ' + index,
      daily: false,
    })
  }

  library.handle('knowledge.import', {
    title: '无正文的普通链接',
    type: 'other',
    date: '2026-12-06',
    text: '',
    daily: false,
    url: 'https://example.test/bookmark',
  })
  const note = library.handle('knowledge.createNote', {
    title: '跨批次复盘',
    category: 'goals',
    markdown: '核验第二批里的原文。',
  }) as { id: string }

  library.handle('knowledge.analyze', { allSources: true, modelId: model.id })
  const draft = await finished(library)

  assert.equal(draft.status, 'ready', draft.error)

  assert.equal(new Set(reviewed).size, 32)

  assert.equal(draft.reviewed, 32)

  assert.equal(reviewed[31], note.id)

  assert.deepEqual(draft.findings[0].sources, [reviewed[0], reviewed[30]])

  assert.deepEqual(
    draft.findings.find(({ category }) => category === 'persona-core')?.sources,
    [reviewed[29], note.id],
  )
})

test('bookmarks remain searchable and profile chat uses observations without sending source originals or links', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-knowledge-profile-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const url = 'https://drive.example.test/folder/share?token=local-only'
  const date = '2026-12-06'
  const models = {
    list: () => [model],
    complete: async (_id: string, _instruction: string, input: string) => {
      assert.doesNotMatch(input, new RegExp('local-only|收藏的资料'))
      const data = JSON.parse(input)

      if (data.profile) {
        assert.doesNotMatch(input, new RegExp('从未发送给画像对话的正文'))

        assert.equal(data.profile[0].markdown, '描述来自资料')

        assert.equal(data.messages.at(-1).text, '这个观察来自哪里？')

        return '来自资料支持的性格观察。'
      }

      assert.equal(data.sources[0].text, '从未发送给画像对话的正文')

      return JSON.stringify({
        findings: [
          {
            category: 'personality',
            markdown: '描述来自资料',
            sources: [data.sources[0].id, data.sources[1].id],
          },
        ],
      })
    },
  }
  const library = new PersonalKnowledge(models, directory)
  const link = library.handle('knowledge.import', {
    title: '收藏的资料',
    type: 'cloud',
    date,
    daily: true,
    text: '',
    url,
  }) as { id: string }
  const match = library.handle('knowledge.status', {
    query: 'folder/share',
  }) as KnowledgeSnapshot

  assert.equal(match.sources[0].url, url)

  assert.equal(match.sources[0].daily, false)

  assert.equal(match.sources[0].bytes, 0)

  assert.throws(
    () =>
      library.handle('knowledge.analyze', {
        sourceIds: [link.id],
        modelId: model.id,
      }),
    new RegExp('需要正文'),
  )

  assert.throws(
    () =>
      library.handle('knowledge.import', {
        title: '坏链接',
        type: 'cloud',
        date,
        daily: false,
        url: 'javascript:alert(1)',
      }),
    new RegExp('HTTP'),
  )
  const source = library.handle('knowledge.import', {
    title: '线上文档摘录',
    type: 'onlineDoc',
    date,
    daily: false,
    url,
    text: '从未发送给画像对话的正文',
  }) as { id: string }

  const review = library.handle('knowledge.import', {
    title: '复盘',
    type: 'journal',
    date,
    daily: false,
    text: '同事也记录了此次讨论。',
  }) as { id: string }

  library.handle('knowledge.analyze', {
    sourceIds: [source.id, review.id],
    modelId: model.id,
  })
  const draft = await finished(library)

  library.handle('knowledge.askProfile', {
    id: draft.id,
    question: '这个观察来自哪里？',
  })

  await delay(10)
  const reopened = new PersonalKnowledge(models, directory)
  const snapshot = reopened.handle('knowledge.status', {}) as KnowledgeSnapshot

  assert.deepEqual(
    snapshot.profileChat?.messages.map(({ role }) => role),
    ['user', 'assistant'],
  )

  assert.match(snapshot.profileChat!.messages[1].text, new RegExp('性格观察'))

  assert.throws(
    () =>
      reopened.handle('knowledge.askProfile', {
        id: 'stale',
        question: '这是另一个版本吗？',
      }),
    new RegExp('最新画像'),
  )
})

test('preserves linked viewing and practice reflections across dates and restarts', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-growth-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const models = { list: () => [], complete: async () => '' }
  const library = new PersonalKnowledge(models, directory)
  const base = {
    title: '沟通课',
    type: 'video',
    date: '2026-11-01',
    text: '',
    url: 'https://b23.tv/test',
    daily: false,
  }
  const original = library.handle('knowledge.import', base) as { id: string }
  const next = {
    reflectionOf: original.id,
    date: '2026-11-03',
    text: '第一次看，记得先听对方说。',
  }
  const first = library.handle('knowledge.import', next) as { id: string }

  assert.deepEqual(library.handle('knowledge.import', next), first)
  const later = library.handle('knowledge.import', {
    ...next,
    reflectionOf: first.id,
    date: '2026-12-06',
    text: '试过之后发现，还要确认理解。',
  }) as { id: string }

  assert.throws(() =>
    library.handle('knowledge.import', { ...next, reflectionOf: 'missing' }),
  )

  assert.throws(() => library.handle('knowledge.import', { ...next, text: '' }))
  const reopened = new PersonalKnowledge(models, directory)
  const { sources, growthRecords } = reopened.handle(
    'knowledge.status',
    {},
  ) as KnowledgeSnapshot

  assert.equal(growthRecords, true)

  assert.deepEqual(
    sources.map((s) => [s.id, s.reflectionRoot]),
    [
      [later.id, original.id],
      [first.id, original.id],
      [original.id, undefined],
    ],
  )

  assert.deepEqual(
    sources.map((s) => s.type),
    ['experience', 'experience', 'video'],
  )

  assert.equal(sources[2].bytes, 0)
  const results = (await reopened.handle('knowledge.search', {
    query: '确认理解',
  })) as { entries: { id: string }[] }

  assert.deepEqual(
    results.entries.map((s) => s.id),
    [later.id],
  )
})
