import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { SoulMemoryIndex } from '../src/services/SoulMemoryIndex'
import type { RagDocument } from '@coder/rag'

/** Exercise real SQLite vectors, FTS and chunking with deterministic local inference.
 * @param context Test cleanup owner.
 * @param timeout Maximum prompt wait in the test.
 */
function fixture(context: TestContext, timeout = 3000) {
  const directory = mkdtempSync(join(tmpdir(), 'coder-memory-rag-'))
  const originals = new Map<string, RagDocument<'source'>>()
  const requests: string[][] = []
  const stats = { scans: 0 }
  const embedding = {
    revision: 'test-e5',
    embed: async (values: string[]) => {
      requests.push(values)

      return values.map((text) =>
        new RegExp('invoice|billing|发票').test(text)
          ? Float32Array.of(1, 0)
          : Float32Array.of(0, 1),
      )
    },
  }
  const index = new SoulMemoryIndex(
    {
      directory: () => directory,
      documents: async function* () {
        stats.scans++

        yield* originals.values()
      },
      original: ({ id }) => originals.get(id),
    },
    embedding,
    timeout,
  )

  context.after(async () => {
    await index.close()

    rmSync(directory, { recursive: true, force: true })
  })

  /** Add an original without interacting with the user's data directory.
   * @param id Stable note identifier.
   * @param text Memory body.
   */
  function note(id: string, text: string) {
    originals.set(id, {
      id,
      text,
      title: 'Note ' + id,
      date: '2026-12-10',
      kind: 'source',
      category: 'progress',
    })
  }

  return { index, originals, requests, embedding, directory, note, stats }
}

test('memory semantic recall finds a synonym without a matching keyword', async (context) => {
  const f = fixture(context)

  f.note('billing', '发票核验已经完成，后续核对付款。')

  f.note('other', '英语练习已完成。')

  await f.index.refresh()

  const notes = await f.index.recall('invoice reconciliation', 2600, 4)

  assert.equal(notes.length, 1)

  assert.match(notes[0].text, new RegExp('发票核验'))

  assert.ok(f.requests.flat().some((text) => text.startsWith('query: ')))

  assert.ok(f.requests.flat().some((text) => text.startsWith('passage: ')))
})

test('private memory reranks a follow-up using the same conversation history', async (context) => {
  const f = fixture(context)
  const other = fixture(context)

  f.note('billing', '发票审批后核对付款。')

  f.note('retry', '恢复英语练习。')

  other.note('private', '发票跨项目私有记录。')

  await Promise.all([f.index.refresh(), other.index.refresh()])

  const question = '那怎么恢复？'
  const history = ['介绍发票审批流程']
  const [notes, privateNotes] = await Promise.all([
    f.index.recall(question, 1300, 4, history),
    other.index.recall(question, 1300, 1, history),
  ])

  assert.deepEqual(
    notes.map(({ id }) => id),
    ['billing'],
  )

  assert.equal(privateNotes[0]?.id, 'private')

  assert.ok(
    f.requests.flat().includes('query: ' + question + '\n' + history[0]),
  )
})

test('long memory is chunked and only relevant fragments fit the injection budget', async (context) => {
  const f = fixture(context)

  f.note(
    'large',
    '# Billing\n\n' + 'invoice reconciliation details '.repeat(100),
  )

  await f.index.refresh()
  const passages = f.requests
    .flat()
    .filter((text) => text.startsWith('passage: '))

  assert.ok(passages.length > 1)

  assert.ok(passages.every((text) => text.length < 520))

  const notes = await f.index.recall('invoice', 1300, 2)

  assert.ok(notes.length > 0 && notes.length <= 2)

  assert.ok(
    Buffer.byteLength(
      JSON.stringify(
        notes.map(({ date, title, text }) => ({ date, title, text })),
      ),
    ) <= 1300,
  )

  assert.ok(notes.every(({ text }) => text.length <= 480))
})

test('updates, deletion and stale originals cannot be recalled; unchanged sources are not re-embedded', async (context) => {
  const f = fixture(context)

  f.note('billing', 'invoice old decision')

  await f.index.refresh()
  const indexed = f.requests
    .flat()
    .filter((text) => text.startsWith('passage: ')).length

  await f.index.refresh()

  assert.equal(
    f.requests.flat().filter((text) => text.startsWith('passage: ')).length,
    indexed,
  )

  f.note('billing', 'invoice revised decision')

  assert.deepEqual(await f.index.recall('invoice', 2600, 4), [])

  await f.index.refresh()

  assert.match((await f.index.recall('invoice', 2600, 4))[0].text, new RegExp('revised'))

  f.originals.delete('billing')

  assert.deepEqual(await f.index.recall('invoice', 2600, 4), [])

  await f.index.refresh()

  assert.deepEqual(await f.index.recall('invoice', 2600, 4), [])
})

test('missing model or failed inference does not fall back to scanning old memory', async (context) => {
  const f = fixture(context)

  f.note('billing', 'invoice decision')

  f.embedding.revision = ''

  assert.deepEqual(await f.index.recall('invoice', 2600, 4), [])

  f.embedding.revision = 'test-e5'

  await f.index.refresh()

  context.mock.method(f.embedding, 'embed', async () => {
    throw new Error('inference failed')
  })

  assert.deepEqual(await f.index.recall('invoice', 2600, 4), [])
})

test('a model revision change suspends old vectors and rebuilds from originals', async (context) => {
  const f = fixture(context)

  f.note('billing', 'invoice decision')

  await f.index.refresh()

  f.embedding.revision = 'new-e5'

  assert.deepEqual(await f.index.recall('invoice', 2600, 4), [])

  await f.index.refresh()

  assert.equal((await f.index.recall('invoice', 2600, 4)).length, 1)
})

test('confirmed recent progress is prioritized after hybrid recall', async (context) => {
  const f = fixture(context)

  f.note('action', 'invoice request submitted')

  f.originals.get('action')!.category = 'action'

  f.note('old', 'invoice decision from yesterday')

  f.originals.get('old')!.date = '2026-12-09'

  f.note('new', 'invoice confirmed today')

  await f.index.refresh()

  assert.match(
    (await f.index.recall('invoice', 1300, 1))[0].text,
    new RegExp('confirmed today'),
  )
})

test('ordinary queries reuse the ready index without scanning every original again', async (context) => {
  const f = fixture(context)

  f.note('billing', 'invoice confirmed')

  await f.index.refresh()
  const scans = f.stats.scans

  for (let query = 0; query < 3; query++) {
    assert.equal((await f.index.recall('invoice', 2600, 4)).length, 1)
  }

  assert.equal(f.stats.scans, scans)
})

test('slow query inference has a bounded wait and cannot delay prompt submission indefinitely', async (context) => {
  const f = fixture(context, 30)

  f.note('billing', 'invoice confirmed')

  await f.index.refresh()
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })

  context.mock.method(f.embedding, 'embed', async (values: string[]) => {
    await waiting

    return values.map(() => Float32Array.of(1, 0))
  })

  try {
    assert.deepEqual(await f.index.recall('invoice', 2600, 4), [])
  } finally {
    release()
  }
})
