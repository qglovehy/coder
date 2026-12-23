import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import test, { beforeEach, afterEach, mock } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as pause } from 'node:timers/promises'
import { KnowledgeEmbedding } from '../src/services/KnowledgeEmbedding'
import { SoulMemoryIndex } from '../src/services/SoulMemoryIndex'
import {
  checkpointSoulHistory,
  closeSoulMemoryIndexes,
  configureSoulMemory,
  prepareSoulTurn,
  pruneSoulMemory,
  soulAgentSettings,
  soulMemoryStatus,
  soulProgress,
  SoulTurnMemory,
} from '../src/services/SoulMemory'
import { userSettings } from '../src/services/UserSettings'
import { agentInstructionsLimit } from '@coder/protocol/settings'

// Use real vector storage with a deterministic substitute for CPU inference.
beforeEach(() => {
  mock.getter(KnowledgeEmbedding.prototype, 'revision', () => 'memory-test')

  mock.method(KnowledgeEmbedding.prototype, 'embed', async (values: string[]) =>
    values.map((value) =>
      new RegExp('unrelated-cat').test(value)
        ? Float32Array.of(0, 1)
        : Float32Array.of(1, 0),
    ),
  )
})

afterEach(async () => {
  await closeSoulMemoryIndexes()

  mock.restoreAll()
})

/** Wait for background indexing to make the saved memory available.
 * @param draft Prepared request using the same memory store.
 */
async function recalled(
  draft: NonNullable<ReturnType<typeof prepareSoulTurn>>,
) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const { context: value } = await draft.retrieve()

    if (value.includes('相关历史记录')) {
      return value
    }

    await pause(20)
  }

  assert.fail('memory index did not become ready')
}

/** 写入旧版本的进展夹具，验证新版本可以继续回读。
 * @param draft 与夹具对应的记忆目录和日期。
 * @param title 进展主题。
 * @param markdown 完整进展记录。
 */
function saveProgress(
  draft: NonNullable<ReturnType<typeof prepareSoulTurn>>,
  title: string,
  markdown: string,
) {
  const file = draft.record(title, 0)

  assert.ok(file)
  const stamp = basename(file).match(new RegExp('-\\d{9}-.+-action\\.md$'))?.[0]

  assert.ok(stamp)
  const path = join(
    dirname(file),
    title + stamp.replace(new RegExp('-action\\.md$'), '-progress.md'),
  )

  unlinkSync(file)

  writeFileSync(path, markdown, 'utf8')

  return path
}

test('new memory uses vectors across CLI sessions and keeps workspace and owner scope', async () => {
  const { directory } = configureSoulMemory(true)
  const cwd = dirname(directory)
  const other = join(cwd, 'other-project')

  mkdirSync(other, { recursive: true })
  const agentId = 'prompt-rag-billing'
  const draft = prepareSoulTurn(cwd, 'billing', { agentId, generalChat: true })!
  const file = saveProgress(
    draft,
    'billing',
    'invoice reviewed and payment pending',
  )

  assert.ok(file.includes('memory-rag'))
  const next = prepareSoulTurn(other, 'invoice', {
    agentId,
    generalChat: true,
  })!

  assert.match(await recalled(next), new RegExp('payment pending'))
  const { context, citations } = await next.retrieve(2)

  assert.match(context, new RegExp('"number":3'))

  assert.equal(citations[0].number, 3)

  assert.equal(citations[0].origin, 'soul')

  assert.match(citations[0].excerpt!, new RegExp('payment pending'))

  assert.match(citations[0].id, new RegExp('^[a-f0-9]{64}$'))

  assert.equal(
    (await prepareSoulTurn(other, 'invoice', { agentId })!.retrieve()).citations
      .length,
    0,
  )

  assert.equal(
    (
      await prepareSoulTurn(cwd, 'invoice', {
        agentId: 'prompt-rag-other',
      })!.retrieve()
    ).citations.length,
    0,
  )

  const legacy = file.replace('memory-rag', 'memory')

  mkdirSync(dirname(legacy), { recursive: true })

  writeFileSync(legacy, 'invoice LEGACY-SENTINEL')

  unlinkSync(file)

  assert.doesNotMatch(
    (await next.retrieve()).context,
    new RegExp('LEGACY-SENTINEL|payment pending'),
  )
})

test('Soul 保存脱敏原文，关闭后保留既有文件', async () => {
  const { directory } = configureSoulMemory(true)
  const agentId = 'prompt-brief'
  const cwd = dirname(directory)
  const now = new Date(2026, 10, 30, 12)
  const long = prepareSoulTurn(cwd, '项目验收', { agentId, now })!

  saveProgress(long, '项目验收大文件', '这条大文件不能被截断回读。'.repeat(400))

  for (const day of [28, 29, 30]) {
    const turn = prepareSoulTurn(cwd, '项目验收', {
      agentId,
      now: new Date(2026, 10, day, 12),
    })!

    saveProgress(turn, '项目验收记录', '项目验收通过。'.repeat(20))
  }
  const secret = '我的口令是 hidden-value'

  prepareSoulTurn(cwd, secret, { agentId, now })!.record(secret, 1)
  const day = join(directory, agentId, 'memory-rag', '2026-11-30')
  const file = readdirSync(day).find((name) => name.endsWith('-action.md'))!
  const record = readFileSync(join(day, file), 'utf8')

  assert.match(record, new RegExp('涉及敏感信息.*附件 1 份'))

  assert.doesNotMatch(record + file, new RegExp('hidden-value'))

  assert.equal(
    prepareSoulTurn(cwd, '继续项目验收', { agentId: '..', now }),
    undefined,
  )

  assert.equal(userSettings({ agentId: '../outside' }).agentId, undefined)

  configureSoulMemory(false)

  assert.equal(soulMemoryStatus().enabled, false)

  assert.equal(prepareSoulTurn(cwd, '项目验收', { agentId, now }), undefined)

  assert.equal(readFileSync(join(day, file), 'utf8'), record)
})

test('progress labels use new originals; unrelated prompts do not force memory injection', async () => {
  const { directory } = configureSoulMemory(true)
  const cwd = dirname(directory)
  const now = new Date()
  const agentId = 'prompt-rag-progress'

  saveProgress(
    prepareSoulTurn(cwd, 'invoice', { agentId, now })!,
    'billing',
    'invoice reviewed',
  )

  assert.equal(soulProgress(cwd, agentId)?.title, 'billing')
  const draft = prepareSoulTurn(cwd, 'invoice', { agentId, now })!

  await recalled(draft)

  assert.equal(
    (await prepareSoulTurn(cwd, 'unrelated-cat', { agentId, now })!.retrieve())
      .citations.length,
    0,
  )

  assert.equal(soulProgress(cwd, 'prompt-unused'), null)
})

test('disabling memory during inference discards the retrieved context', async () => {
  const { directory } = configureSoulMemory(true)
  const cwd = dirname(directory)
  const agentId = 'prompt-memory-race'

  saveProgress(
    prepareSoulTurn(cwd, 'invoice', { agentId })!,
    'billing',
    'invoice confirmed',
  )
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })

  mock.method(SoulMemoryIndex.prototype, 'recall', async () => {
    await waiting

    return [
      {
        id: 'invoice',
        date: '2026-12-10',
        title: 'billing',
        text: 'invoice confirmed',
      },
    ]
  })
  const pending = prepareSoulTurn(cwd, 'invoice', { agentId })!.retrieve()

  soulAgentSettings(agentId, { enabled: false })

  release()

  assert.deepEqual(await pending, { context: '', citations: [] })
})

test('代理完整接收 16000 字符的智能体提示词，拒绝超限', () => {
  const customInstructions = '学'.repeat(agentInstructionsLimit)

  assert.equal(
    userSettings({ customInstructions }).customInstructions,
    customInstructions,
  )

  assert.throws(
    () => userSettings({ customInstructions: customInstructions + '多' }),
    new RegExp('16000'),
  )
})

test('轮次完成后保存一次进展，停用或快速重新开启时不写入旧轮次', () => {
  const { directory } = configureSoulMemory(true)
  const cwd = dirname(directory)
  const agentId = 'prompt-checkpoints'
  const memory = new SoulTurnMemory(({ state }) => events.push(state))
  const events: string[] = []
  const answer = {
    id: 'answer',
    type: 'agentMessage',
    text: '第 7 天完成口语练习。\n下一步：练习追问。\n    ```\n不要记录的代码。\n    ```',
  }
  const turn = { id: 'turn-1', status: 'completed', items: [answer] }
  const prepare = () => prepareSoulTurn(cwd, '练习英语口语', { agentId })
  const pending = memory.begin('thread', prepare(), '练习英语口语', 0)!
  const folder = join(directory, agentId, 'memory-rag')

  assert.equal(existsSync(folder), false)

  memory.completed('thread', turn)

  pending.accept(turn.id)

  memory.completed('thread', turn)

  const day = join(folder, readdirSync(folder)[0])
  const notes = readdirSync(day)
  const saved = notes.find((note) => note.endsWith('-progress.md'))!

  assert.equal(notes.length, 2)

  assert.match(
    readFileSync(join(day, saved), 'utf8'),
    new RegExp('结果：第 7 天完成口语练习。\\n- 下一步：练习追问。'),
  )

  assert.doesNotMatch(readFileSync(join(day, saved), 'utf8'), new RegExp('不要记录'))

  assert.deepEqual(events, ['saving', 'saved'])

  memory.begin('thread', prepare(), '练习英语口语', 0)?.accept('turn-2')

  configureSoulMemory(false)

  assert.equal(soulProgress(cwd, agentId), null)

  assert.equal(prepare(), undefined)

  configureSoulMemory(true)

  memory.completed('thread', { ...turn, id: 'turn-2' })

  assert.deepEqual(events, ['saving', 'saved'])

  assert.equal(
    readdirSync(day).filter((note) => note.endsWith('-progress.md')).length,
    1,
  )
})

test('每个智能体的记忆量和保留天数独立，清理仅删除过期的记忆记录', async () => {
  const { directory } = configureSoulMemory(true)
  const cwd = dirname(directory)
  const now = new Date()
  const earlier = new Date(now)
  const agentId = 'prompt-levels'
  const other = 'prompt-levels-other'

  earlier.setDate(earlier.getDate() - 4)
  const records: string[] = []

  for (const id of [agentId, other]) {
    records.push(
      saveProgress(
        prepareSoulTurn(cwd, '英语课程', { agentId: id, now: earlier })!,
        '旧记录',
        '已完成早期英语课程。',
      ),
    )
  }
  const extraFile = join(dirname(records[0]), '自定义.md')

  writeFileSync(extraFile, '独立文件')

  for (const index of [1, 2, 3]) {
    saveProgress(
      prepareSoulTurn(cwd, '英语课程', { agentId, now })!,
      '课程' + index,
      '完成本周英语口语课程 ' + index + '。',
    )
  }
  const recalls = async (threadId: string) => {
    const value = await recalled(
      prepareSoulTurn(cwd, '英语课程', { agentId, threadId, now })!,
    )

    return JSON.parse(value.split('\n').at(-1)!)
  }

  assert.equal(soulAgentSettings(agentId).level, 'low')

  assert.equal(soulAgentSettings(agentId).retentionDays, null)

  assert.equal((await recalls('low')).length, 1)

  soulAgentSettings(agentId, { level: 'medium', retentionDays: null })

  assert.equal((await recalls('medium')).length, 2)

  soulAgentSettings(agentId, { level: 'high', retentionDays: 2 })

  await pruneSoulMemory(now)

  assert.equal((await recalls('high')).length, 3)

  assert.equal(existsSync(records[0]), false)

  const memory = dirname(dirname(records[0]))
  const scope = basename(records[0]).match(new RegExp('-([a-f0-9]{24})-progress\\.md$'))![1]
  const db = new DatabaseSync(join(memory, 'index-' + scope, 'index.sqlite'), {
    readOnly: true,
  })

  try {
    assert.ok(
      !db.prepare('SELECT key FROM materials').all().some(({ key }) =>
        String(key).includes(basename(records[0])),
      ),
    )
  } finally {
    db.close()
  }

  assert.equal(existsSync(records[1]), true)

  assert.equal(existsSync(extraFile), true)

  assert.equal(soulAgentSettings(other).level, 'low')

  assert.equal(soulAgentSettings(other).retentionDays, null)

  assert.throws(
    () => soulAgentSettings(agentId, { level: 'low', retentionDays: 0 }),
    new RegExp('无效'),
  )

  assert.throws(
    () => soulAgentSettings(agentId, { level: 'low', retentionDays: '7' }),
    new RegExp('无效'),
  )
})

test('继承旧版记忆开关后可独立控制回读、保存、提示和到期清理', async () => {
  const { directory } = configureSoulMemory(false)
  const cwd = dirname(directory)
  const first = 'prompt-switch-first'
  const second = 'prompt-switch-second'
  const now = new Date()
  const yesterday = new Date(now)

  yesterday.setDate(yesterday.getDate() - 1)

  soulAgentSettings(first, { showSaveNotice: false, level: 'high' })

  assert.equal(soulAgentSettings(first).enabled, false)

  assert.equal(soulAgentSettings(second).enabled, false)

  assert.equal(prepareSoulTurn(cwd, '记录进展', { agentId: first }), undefined)

  soulAgentSettings(first, { enabled: true })

  soulAgentSettings(second, { enabled: true })

  const notes = [first, second].map((agentId) =>
    saveProgress(
      prepareSoulTurn(cwd, '记录进展', { agentId, now: yesterday })!,
      '昨日进展',
      '已完成验收。',
    ),
  )
  const firstTurn = prepareSoulTurn(cwd, '继续验收', { agentId: first })!
  const secondTurn = prepareSoulTurn(cwd, '继续验收', { agentId: second })!

  assert.match(await recalled(firstTurn), new RegExp('已完成验收'))

  assert.equal(soulAgentSettings(first).level, 'high')

  assert.equal(soulAgentSettings(first).showSaveNotice, false)

  assert.equal(soulAgentSettings(second).showSaveNotice, true)

  soulAgentSettings(first, { enabled: false, retentionDays: 1 })

  soulAgentSettings(second, { retentionDays: 1 })

  assert.equal(soulProgress(cwd, first), null)

  assert.equal(prepareSoulTurn(cwd, '继续验收', { agentId: first }), undefined)

  assert.ok(secondTurn.record('继续验收', 0))

  await pruneSoulMemory(now)

  assert.equal(existsSync(notes[0]), true)

  assert.equal(existsSync(notes[1]), false)

  soulAgentSettings(first, { enabled: true, retentionDays: null })

  assert.equal(firstTurn.record('继续验收', 0), undefined)

  assert.equal(soulProgress(cwd, first)?.title, '昨日进展')

  assert.throws(() => soulAgentSettings(first, { enabled: 'false' }), new RegExp('无效'))
})

test('可多选保存时机，关闭保存提示后仍写入，并且压缩与归档同一轮只保存一份', () => {
  const { directory } = configureSoulMemory(true)
  const cwd = dirname(directory)
  const agentId = 'prompt-save-choices'
  const events: string[] = []
  const tracker = new SoulTurnMemory(({ state }) => events.push(state))
  const threadId = 'timing'
  const turn = {
    id: 'result',
    status: 'completed',
    items: [
      { id: 'user', type: 'userMessage', text: '接续口语练习' },
      {
        id: 'answer',
        type: 'agentMessage',
        text: '完成第七天问答练习。\n下一步：今天练习追问。',
      },
    ],
  }

  assert.deepEqual(soulAgentSettings(agentId).saveOn, [
    'messageAccepted',
    'turnCompleted',
  ])

  soulAgentSettings(agentId, {
    saveOn: ['manualCompaction', 'archived'],
    showSaveNotice: false,
  })

  soulAgentSettings(agentId, { level: 'high' })

  assert.deepEqual(soulAgentSettings(agentId).saveOn, [
    'manualCompaction',
    'archived',
  ])

  assert.equal(soulAgentSettings(agentId).showSaveNotice, false)

  assert.throws(
    () => soulAgentSettings(agentId, { saveOn: ['unknown'] }),
    new RegExp('无效'),
  )

  tracker
    .begin(
      threadId,
      prepareSoulTurn(cwd, '接续口语练习', { agentId }),
      '接续口语练习',
      0,
    )
    ?.accept(turn.id)

  tracker.answered(threadId, { question: { answers: ['用户答案'] } })

  tracker.completed(threadId, turn)
  const memory = join(directory, agentId, 'memory-rag')

  assert.equal(existsSync(memory), false)

  const persisted = JSON.parse(JSON.stringify(turn))

  checkpointSoulHistory(
    cwd,
    'project',
    threadId,
    [persisted],
    'manualCompaction',
    ({ state }) => events.push(state),
  )

  checkpointSoulHistory(
    cwd,
    'project',
    threadId,
    [persisted],
    'archived',
    ({ state }) => events.push(state),
  )

  const folder = join(memory, readdirSync(memory)[0])
  const notes = readdirSync(folder)

  assert.equal(notes.length, 1)

  assert.match(
    readFileSync(join(folder, notes[0]), 'utf8'),
    new RegExp('完成第七天问答练习'),
  )

  assert.deepEqual(events, [])
})

test('回复和自动压缩可独立保存，等待提问和手动压缩不会误触发', () => {
  const { directory } = configureSoulMemory(true)
  const cwd = dirname(directory)
  const agentId = 'prompt-auto-and-question'
  const events: string[] = []
  const tracker = new SoulTurnMemory(({ state }) => events.push(state))
  const threadId = 'thread'
  const turnId = 'turn'

  soulAgentSettings(agentId, {
    saveOn: ['questionAnswered', 'automaticCompaction'],
  })

  tracker
    .begin(
      threadId,
      prepareSoulTurn(cwd, '进行练习', { agentId }),
      '进行练习',
      0,
    )
    ?.accept(turnId)

  tracker.checkpoint(threadId, 'manualCompaction')

  assert.deepEqual(events, [])

  tracker.answered(threadId, { question: { answers: ['不可记录的答案细节'] } })

  tracker.automatic(threadId)

  tracker.automatic(threadId)

  tracker.completed(threadId, {
    id: turnId,
    status: 'completed',
    items: [{ id: 'a', type: 'agentMessage', text: '完成第八天的口语练习。' }],
  })

  const memory = join(directory, agentId, 'memory-rag')
  const folder = join(memory, readdirSync(memory)[0])
  const notes = readdirSync(folder)
    .map((file) => readFileSync(join(folder, file), 'utf8'))
    .join('\n')

  assert.match(notes, new RegExp('已回答 1 个问题'))

  assert.doesNotMatch(notes, new RegExp('不可记录'))

  assert.match(notes, new RegExp('自动压缩时'))

  assert.match(notes, new RegExp('完成第八天'))

  assert.deepEqual(events, [
    'saving',
    'saved',
    'saving',
    'saved',
    'saving',
    'saved',
  ])
})
