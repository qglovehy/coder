import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import {
  mkdtemp,
  mkdir,
  lstat,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, toNamespacedPath } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import {
  privateConfigAvailability,
  privateConfigDirectory,
  followPrivateConfigPath,
} from '../../../config/local.mjs'
import {
  deleteMigrationBackup,
  migrateStoppedStorage,
  prepareStorageBackupDeletion,
  recordBackupDeletionFailure,
  prepareStorageMigration,
  recordStorageMigrationCancelled,
  stageStorageMigration,
  storageStatus,
} from '../src/services/storageMigration.mjs'

/** 读取临时状态库用于核对迁移前后的索引。
 * @param file 临时测试目录里的 SQLite 路径。
 */
function historyRows(file: string) {
  const database = new DatabaseSync(file, { readOnly: true })

  try {
    return database
      .prepare(
        'SELECT id, rollout_path, title, archived FROM threads ORDER BY id',
      )
      .all()
      .map((row) => ({ ...row }))
  } finally {
    database.close()
  }
}

test('relocates Codex session and archive indexes before completing storage migration', async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'coder-history-paths-')),
  )

  t.after(() => rm(root, { recursive: true, force: true }))
  const source = join(root, '.coder')
  const destination = join(root, 'destination')
  const home = join('cli', 'codex')
  const active = join('sessions', '2026', '12', '08', 'rollout-active.jsonl')
  const archived = join('archived_sessions', 'rollout-archived.jsonl.zst')
  const missing = join(source, home, 'sessions', 'rollout-missing.jsonl')
  const external = join(root, 'external', active)

  await mkdir(destination)

  for (const rollout of [active, archived]) {
    const file = join(source, home, rollout)

    await mkdir(dirname(file), { recursive: true })

    await writeFile(file, 'fixture history')
  }

  const originalDb = join(source, home, 'state_5.sqlite')
  const database = new DatabaseSync(originalDb)

  try {
    database.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, title TEXT, archived INTEGER);
    `)
    const insert = database.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)')

    insert.run(
      'active',
      toNamespacedPath(join(source, home, active)),
      '当前会话',
      0,
    )

    insert.run('archived', join(source, home, archived), '归档会话', 1)

    insert.run('external', external, '外部会话', 0)

    insert.run('missing', missing, '源文件缺失', 0)
  } finally {
    database.close()
  }

  const originalRows = historyRows(originalDb)
  const plan = await prepareStorageMigration(destination, source)
  const staged = await stageStorageMigration(plan, () => {})
  const result = await migrateStoppedStorage(staged)

  assert.equal(result.status, 'completed', result.message)

  const targetHome = join(plan.target, home)
  const targetDb = join(targetHome, 'state_5.sqlite')
  const expected = [
    { ...originalRows[0], rollout_path: join(targetHome, active) },
    { ...originalRows[1], rollout_path: join(targetHome, archived) },
    ...originalRows.slice(2),
  ]

  assert.deepEqual(historyRows(targetDb), expected)

  assert.deepEqual(historyRows(originalDb), originalRows)

  // Recreate an older migration's stale index without changing its copied rollouts.
  const legacy = new DatabaseSync(targetDb)

  try {
    const reset = legacy.prepare(
      'UPDATE threads SET rollout_path = ? WHERE id = ?',
    )

    reset.run(originalRows[0].rollout_path, 'active')
  } finally {
    legacy.close()
  }

  await deleteMigrationBackup(
    await prepareStorageBackupDeletion(plan.id, source),
  )
  const nextDestination = join(root, 'next-destination')

  await mkdir(nextDestination)

  const nextPlan = await prepareStorageMigration(nextDestination, source)
  const nextResult = await migrateStoppedStorage(nextPlan)

  assert.equal(nextResult.status, 'completed', nextResult.message)

  const nextHome = join(nextPlan.target, home)

  assert.deepEqual(historyRows(join(nextHome, 'state_5.sqlite')), [
    { ...originalRows[0], rollout_path: join(nextHome, active) },
    { ...originalRows[1], rollout_path: join(nextHome, archived) },
    ...originalRows.slice(2),
  ])

  assert.equal(
    await readFile(join(nextHome, active), 'utf8'),
    'fixture history',
  )
})

test('switches to verified data despite a late write, then cleans the retained copy once', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'coder-storage-late-write-'))

  t.after(() => rm(root, { recursive: true, force: true }))
  const source = join(root, '.coder')
  const destination = join(root, 'destination')
  const original = join(source, 'original.txt')
  const pending = join(source, 'pending.txt')

  await mkdir(source)

  await mkdir(destination)

  await writeFile(original, 'verified data')

  await writeFile(pending, 'before shutdown')
  const plan = await prepareStorageMigration(destination, source)
  const staged = await stageStorageMigration(plan, () => {})

  await writeFile(pending, 'after shutdown, before final copy')
  const copyOriginal = fs.copyFile
  const mocked = t.mock.method(
    fs,
    'copyFile',
    async (...args: Parameters<typeof copyOriginal>) => {
      await copyOriginal(...args)

      if (args[0] === pending) {
        await writeFile(original, 'late write to the retained source')
      }
    },
  )

  syncBuiltinESMExports()

  const result = await migrateStoppedStorage(staged).finally(() => {
    mocked.mock.restore()

    syncBuiltinESMExports()
  })

  assert.equal(result.status, 'completed', result.message)

  assert.equal((await storageStatus(source)).current, plan.target)

  assert.equal(
    await readFile(original, 'utf8'),
    'late write to the retained source',
  )

  assert.equal(
    await readFile(join(plan.target, 'original.txt'), 'utf8'),
    'verified data',
  )

  assert.equal(
    await readFile(join(plan.target, 'pending.txt'), 'utf8'),
    'after shutdown, before final copy',
  )

  const deletion = await prepareStorageBackupDeletion(plan.id, source)

  await deleteMigrationBackup(deletion)

  await assert.rejects(lstat(source), { code: 'ENOENT' })

  await assert.rejects(
    prepareStorageBackupDeletion(plan.id, source),
    new RegExp('旧目录记录已变化'),
  )

  assert.equal((await storageStatus(source)).current, plan.target)
})

test('cancels online copying, removes only staging data, and allows a retry', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'coder-cancel-storage-'))

  t.after(() => rm(root, { recursive: true, force: true }))
  const source = join(root, '.coder')
  const destination = join(root, 'target')

  await mkdir(source)

  await mkdir(destination)

  await writeFile(join(source, 'a.txt'), '原资料')

  await writeFile(join(source, 'b.txt'), '未复制的资料')
  const plan = await prepareStorageMigration(destination, source)
  const controller = new AbortController()
  const staging = join(plan.parent, '.coder-copy-' + plan.id)

  await assert.rejects(
    stageStorageMigration(
      plan,
      ({ copied }) => {
        if (copied === 1) {
          controller.abort()
        }
      },
      controller.signal,
    ),
    { name: 'AbortError' },
  )

  await recordStorageMigrationCancelled(plan)

  assert.equal((await storageStatus(source)).last?.status, 'cancelled')

  assert.equal(await readFile(join(source, 'a.txt'), 'utf8'), '原资料')

  await assert.rejects(realpath(staging), { code: 'ENOENT' })

  await assert.rejects(realpath(plan.target), { code: 'ENOENT' })

  const retry = await prepareStorageMigration(destination, source)
  const staged = await stageStorageMigration(retry, () => {})

  assert.equal((await migrateStoppedStorage(staged)).status, 'completed')

  assert.equal(await readFile(join(source, 'b.txt'), 'utf8'), '未复制的资料')
})

test(
  'switches configuration while a Windows process still uses the original directory',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'coder-storage-lock-'))
    const source = join(root, '.coder')
    const serviceDirectory = join(source, 'auxiliary-service')
    const destination = join(root, 'target')

    await mkdir(serviceDirectory, { recursive: true })

    await mkdir(destination)

    await writeFile(join(source, 'data.txt'), '原资料')

    const child = spawn(
      process.execPath,
      ['-e', "console.log('ready'); setInterval(() => {}, 1000)"],
      {
        cwd: serviceDirectory,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    )
    const exited = once(child, 'exit')

    t.after(async () => {
      child.kill()

      await exited

      await rm(root, { recursive: true, force: true })
    })

    await Promise.race([once(child.stdout!, 'data'), exited])
    const original = await lstat(source)

    const plan = await prepareStorageMigration(destination, source)
    const staged = await stageStorageMigration(plan, () => {})
    const result = await migrateStoppedStorage(staged)

    assert.equal(result.status, 'completed', result.message)

    assert.equal(result.retained, source)

    assert.equal(child.exitCode, null)

    assert.equal(await readFile(join(source, 'data.txt'), 'utf8'), '原资料')

    assert.equal(
      await readFile(join(plan.target, 'data.txt'), 'utf8'),
      '原资料',
    )
    const retained = await lstat(source)

    assert.equal(retained.isSymbolicLink(), false)

    assert.equal(retained.ino, original.ino)

    assert.equal(
      privateConfigDirectory({ CODER_CONFIG_DIR: source }),
      plan.target,
    )
  },
)

test('reports an unavailable migration disk without recreating the data directory', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'coder-storage-offline-'))

  t.after(() => rm(root, { recursive: true, force: true }))
  const alias = join(root, '.coder')
  const target = join(root, 'offline-drive', '.coder')
  const env = { CODER_CONFIG_DIR: alias }

  assert.deepEqual(privateConfigAvailability(env), {
    status: 'missing',
    path: alias,
  })

  await symlink(
    target,
    alias,
    process.platform === 'win32' ? 'junction' : 'dir',
  )

  assert.deepEqual(privateConfigAvailability(env), {
    status: 'offline',
    path: alias,
    target,
  })

  assert.throws(() => privateConfigDirectory(env), new RegExp('数据盘未连接'))
})

test('switches a legacy junction without changing it and removes the inactive data only on confirmation', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'coder-legacy-storage-'))

  t.after(() => rm(root, { recursive: true, force: true }))
  const anchor = join(root, '.coder')
  const old = join(root, 'legacy', '.coder')
  const destination = join(root, 'target')
  const env = { CODER_CONFIG_DIR: anchor }

  await mkdir(old, { recursive: true })

  await mkdir(destination)

  await symlink(old, anchor, process.platform === 'win32' ? 'junction' : 'dir')

  await writeFile(join(old, 'library.json'), '{}')

  const plan = await prepareStorageMigration(destination, anchor)
  const result = await migrateStoppedStorage(plan)

  assert.equal(result.status, 'completed', result.message)

  assert.equal(result.retained, old)

  assert.equal(await realpath(anchor), old)

  assert.equal(privateConfigDirectory(env), plan.target)

  await deleteMigrationBackup(
    await prepareStorageBackupDeletion(plan.id, anchor),
  )

  await assert.rejects(lstat(old), { code: 'ENOENT' })

  assert.equal(
    await readFile(join(privateConfigDirectory(env), 'library.json'), 'utf8'),
    '{}',
  )
})

test('copies and verifies storage before changing configuration, preserving the original paths', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'coder-storage-move-'))

  t.after(() => rm(root, { recursive: true, force: true }))
  const source = join(root, 'old', '.coder')
  const env = { CODER_CONFIG_DIR: source }
  const first = join(root, 'first')
  const second = join(root, 'second')

  await mkdir(join(source, 'personal-knowledge'), { recursive: true })

  await mkdir(first)

  await mkdir(second)

  await writeFile(join(source, 'personal-knowledge', 'record.md'), '私人资料\n')

  await mkdir(join(source, 'skills', 'example'), { recursive: true })

  await writeFile(join(source, 'skills', 'example', 'SKILL.md'), '技能\n')

  await writeFile(join(source, '.env'), 'FIXTURE=1\n')

  await symlink(
    join(source, 'personal-knowledge'),
    join(source, 'library-alias'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )

  await assert.rejects(
    prepareStorageMigration(source, source),
    new RegExp('独立位置'),
  )

  const firstPlan = await prepareStorageMigration(first, source)

  assert.equal(firstPlan.required, undefined)

  await mkdir(firstPlan.target)

  const occupied = join(firstPlan.target, 'existing.txt')

  await writeFile(occupied, '保留目标上的文件')

  await assert.rejects(
    prepareStorageMigration(first, source),
    new RegExp('已有'),
  )

  const blocked = await migrateStoppedStorage(firstPlan)

  assert.equal(blocked.status, 'failed')

  assert.match(blocked.message, new RegExp('检查迁移位置失败.*已有'))

  assert.equal((await storageStatus(source)).last?.id, firstPlan.id)

  assert.equal(
    await readFile(join(source, 'personal-knowledge', 'record.md'), 'utf8'),
    '私人资料\n',
  )

  assert.equal(await readFile(occupied, 'utf8'), '保留目标上的文件')

  await rm(occupied)

  const direct = await prepareStorageMigration(firstPlan.target, source)

  assert.equal(direct.target, firstPlan.target)

  assert.ok(direct.targetIdentity)

  assert.ok((await prepareStorageMigration(first, source, true)).required! > 0)

  await writeFile(occupied, '预检后写入')

  assert.equal((await migrateStoppedStorage(direct)).status, 'failed')

  assert.equal(await readFile(occupied, 'utf8'), '预检后写入')

  await rm(occupied)

  const verified: { copied: number; total: number; copiedBytes: number }[] = []
  const staged = await stageStorageMigration(direct, (progress) =>
    verified.push(progress),
  )

  assert.equal(await realpath(source), source)

  assert.equal(verified.at(-1)?.copied, verified.at(-1)?.total)

  assert.ok(verified.at(-1)!.copiedBytes > 0)

  await writeFile(join(source, '.env'), 'FIXTURE=2\n')

  await rm(join(source, 'skills', 'example', 'SKILL.md'))

  await writeFile(join(source, 'skills', 'example', 'updated.md'), '新技能\n')

  const result = await migrateStoppedStorage(staged)

  assert.equal(result.status, 'completed', result.message)

  assert.equal(result.retained, source)

  assert.equal(await realpath(source), source)

  assert.equal(privateConfigDirectory(env), firstPlan.target)

  assert.equal(
    followPrivateConfigPath(join(source, 'cli', 'codex'), env),
    join(firstPlan.target, 'cli', 'codex'),
  )

  assert.equal(
    followPrivateConfigPath(join(first, 'external'), env),
    join(first, 'external'),
  )

  assert.equal(
    await readFile(join(firstPlan.target, '.env'), 'utf8'),
    'FIXTURE=2\n',
  )

  assert.equal(
    await readFile(
      join(firstPlan.target, 'skills', 'example', 'updated.md'),
      'utf8',
    ),
    '新技能\n',
  )

  await assert.rejects(
    readFile(join(firstPlan.target, 'skills', 'example', 'SKILL.md')),
    { code: 'ENOENT' },
  )

  assert.equal(
    await readFile(join(result.retained, '.env'), 'utf8'),
    'FIXTURE=2\n',
  )

  await assert.rejects(
    prepareStorageBackupDeletion(firstPlan.id, source),
    new RegExp('旧目录记录已变化'),
  )

  const confirmed = await prepareStorageBackupDeletion(result.id, source)

  await assert.rejects(
    deleteMigrationBackup({ ...confirmed, retained: confirmed.current }),
    new RegExp('旧目录记录已变化'),
  )

  await recordBackupDeletionFailure(confirmed, new Error('目录仍被占用'))
  const failed = (await storageStatus(source)).last

  assert.equal(failed?.deletion?.status, 'failed')

  assert.equal(failed?.retained, source)
  const deletion = await prepareStorageBackupDeletion(result.id, source)

  await deleteMigrationBackup(deletion)

  assert.deepEqual((await storageStatus(source)).last?.deletion, {
    id: deletion.operationId,
    status: 'completed',
  })

  await assert.rejects(realpath(result.retained), { code: 'ENOENT' })

  await writeFile(
    join(privateConfigDirectory(env), 'personal-knowledge', 'new.md'),
    '重连后写入\n',
  )

  const next = await migrateStoppedStorage(
    await prepareStorageMigration(second, source),
  )

  assert.equal(next.status, 'completed', next.message)

  assert.equal(next.retained, firstPlan.target)

  assert.equal(
    await readFile(join(firstPlan.target, '.env'), 'utf8'),
    'FIXTURE=2\n',
  )

  await deleteMigrationBackup(
    await prepareStorageBackupDeletion(next.id, source),
  )

  await assert.rejects(realpath(firstPlan.target), { code: 'ENOENT' })

  assert.equal(
    await readFile(
      join(privateConfigDirectory(env), 'personal-knowledge', 'new.md'),
      'utf8',
    ),
    '重连后写入\n',
  )

  assert.equal(
    await readFile(
      join(privateConfigDirectory(env), 'library-alias', 'new.md'),
      'utf8',
    ),
    '重连后写入\n',
  )

  assert.equal(
    (await storageStatus(source)).current,
    await realpath(join(second, '.coder')),
  )

  await rm(next.target, { recursive: true })

  assert.deepEqual(privateConfigAvailability(env), {
    status: 'offline',
    path: source,
    target: next.target,
  })

  assert.throws(() => privateConfigDirectory(env), new RegExp('数据盘未连接'))
})
