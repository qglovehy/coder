import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkspaceHistory } from '../src/services/WorkspaceHistory'

test('隔离损坏会话原件，保留正常会话，重新启动不会重复隔离', (context) => {
  const dir = mkdtempSync(join(tmpdir(), 'history-recovery-'))

  context.after(() => rmSync(dir, { recursive: true, force: true }))
  const history = new WorkspaceHistory(dir)
  const healthy = history.create('project', { provider: 'codex' })
  const conversations = join(dir, 'conversations')
  const damagedFiles = [Buffer.alloc(4096), Buffer.from('{broken'), Buffer.from('null')].map((bytes) => {
    const record = history.create('project', { provider: 'codex' })
    const name = record.id + '.json'

    writeFileSync(join(conversations, name), bytes)
    return { name, bytes }
  })

  const restored = new WorkspaceHistory(dir)

  assert.deepEqual([...restored.conversations.keys()], [healthy.id])
  const files = readdirSync(conversations)
  for (const { name, bytes } of damagedFiles) {
    const backup = files.find((file) => file.startsWith(name + '.corrupt-'))

    assert.ok(backup)
    assert.ok(!files.includes(name))
    assert.deepEqual(readFileSync(join(conversations, backup)), bytes)
  }
  assert.deepEqual([...new WorkspaceHistory(dir).conversations.keys()], [healthy.id])
  assert.deepEqual(readdirSync(conversations), files)
})

test('大历史列表不保留正文，首次打开保留完整记录和对象身份，存档变更时拒绝覆盖', (context) => {
  const dir = mkdtempSync(join(tmpdir(), 'history-load-'))

  context.after(() => rmSync(dir, { recursive: true, force: true }))
  const history = new WorkspaceHistory(dir)
  const record = history.create('project', { provider: 'codex' })

  record.turns = [
    {
      id: 't',
      status: 'completed',
      items: [
        { id: 'q', type: 'userMessage', text: '旧标题' },
        { id: 'a', type: 'agentMessage', text: '文'.repeat(40000) },
      ],
    },
  ]

  history.save(record)
  const repo = new WorkspaceHistory(dir)
  const loaded = repo.conversations.get(record.id)!

  assert.deepEqual(repo.public(loaded, false), history.public(record, false))

  assert.ok(Object.getOwnPropertyDescriptor(loaded, 'turns')?.get)
  const file = join(dir, 'conversations', record.id + '.json')
  const original = readFileSync(file, 'utf8')
  const edited = original.replace('旧标题', '新标题')

  writeFileSync(file, edited)

  assert.throws(() => repo.save(loaded), new RegExp('已变更'))

  assert.equal(readFileSync(file, 'utf8'), edited)

  writeFileSync(file, original)

  assert.deepEqual(repo.public(loaded), history.public(record))

  assert.equal(loaded.turns, loaded.turns)

  loaded.turns[0].items[1].text += '补发'

  repo.save(loaded)

  assert.deepEqual(
    new WorkspaceHistory(dir).conversations.get(record.id)!.turns,
    loaded.turns,
  )
})
