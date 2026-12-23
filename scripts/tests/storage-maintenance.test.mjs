import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  utimesSync,
  existsSync,
  rmSync,
  symlinkSync,
  readFileSync,
  truncateSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  maintainStorage,
  ownPackageStaging,
  scheduleStorageMaintenance,
} from '../storage-maintenance.mjs'

const day = 24 * 60 * 60 * 1000
const now = Date.now()

/** 创建隔离的用户目录及安装目录，不访问真实用户数据。
 * @param context 测试生命周期。
 */
function fixture(context) {
  const root = mkdtempSync(join(tmpdir(), 'coder-storage-test-'))
  const directory = join(root, '.coder')
  const workspace = join(root, 'installed')

  mkdirSync(directory)

  mkdirSync(workspace)

  context.after(() => rmSync(root, { recursive: true, force: true }))

  const temporaryDirectory = join(root, 'temporary')

  mkdirSync(temporaryDirectory)

  return { root, directory, workspace, temporaryDirectory }
}

/** 写入测试文件并设定闲置时长。
 * @param file 文件绝对路径。
 * @param body 文件内容。
 * @param age 距测试时钟的毫秒数。
 */
function put(file, body = 'payload', age = 2 * day) {
  mkdirSync(join(file, '..'), { recursive: true })

  writeFileSync(file, body)

  utimesSync(file, new Date(now - age), new Date(now - age))

  return file
}

/** 给整个临时目录设置固定修改时间。
 * @param directory 要设定时间的目录。
 * @param age 闲置毫秒数。
 */
function ageDirectory(directory, age = 2 * day) {
  utimesSync(directory, new Date(now - age), new Date(now - age))
}

test('preview is read-only; apply removes only idle allowlisted staging', async (context) => {
  const state = fixture(context)
  const staging = join(
    state.directory,
    'package-staging',
    'release-' + randomUUID(),
  )

  put(join(staging, 'large.bin'), '1234567890')

  ageDirectory(staging)
  const unknown = put(join(state.directory, 'package-staging/keep-me/file'))
  const preview = await maintainStorage({ ...state, now })

  assert.deepEqual(preview.candidates, [{ path: staging, bytes: 10 }])

  assert.equal(preview.bytes, 10)

  assert.equal(existsSync(staging), true)

  assert.deepEqual(preview.deleted, [])
  const result = await maintainStorage({ ...state, now, apply: true })

  assert.equal(result.bytes, 10)

  assert.equal(result.deleted.length, 1)

  assert.equal(existsSync(staging), false)

  assert.equal(existsSync(unknown), true)

  assert.deepEqual(
    (await maintainStorage({ ...state, now, apply: true })).deleted,
    [],
  )
})

test('live owners, malformed owners and recent nested writes are protected', async (context) => {
  const state = fixture(context)
  const active = join(
    state.directory,
    'package-staging',
    'release-' + randomUUID(),
  )

  ownPackageStaging(active)

  assert.equal(
    JSON.parse(readFileSync(join(active, '.coder-storage-owner.json'))).pid,
    process.pid,
  )

  utimesSync(
    join(active, '.coder-storage-owner.json'),
    new Date(now - 10 * day),
    new Date(now - 10 * day),
  )

  ageDirectory(active, 10 * day)
  const recent = join(
    state.directory,
    'package-staging',
    'release-' + randomUUID(),
  )

  put(join(recent, 'nested/new.bin'), 'recent', 100)

  ageDirectory(join(recent, 'nested'))

  ageDirectory(recent)
  const malformed = join(
    state.directory,
    'package-staging',
    'release-' + randomUUID(),
  )

  put(join(malformed, '.coder-storage-owner.json'), '{broken')

  ageDirectory(malformed)
  const result = await maintainStorage({
    ...state,
    now,
    apply: true,
  })

  assert.equal(existsSync(active), true)

  assert.equal(existsSync(malformed), true)

  assert.equal(existsSync(recent), true)

  assert.equal(result.deleted.length, 0)

  assert.equal(result.errors.length, 1)
  // 新写入文件在实际时钟的 24 小时内不能删除。
  const recent2 = join(
    state.directory,
    'package-staging',
    'release-' + randomUUID(),
  )

  put(join(recent2, 'new.bin'), 'recent', 100)

  ageDirectory(recent2)

  assert.equal(
    (await maintainStorage({ ...state, now, apply: true })).deleted.length,
    0,
  )
})

test('dead packaging owners are collected after the idle grace', async (context) => {
  const state = fixture(context)
  const target = join(
    state.directory,
    'package-staging',
    'release-' + randomUUID(),
  )

  put(
    join(target, '.coder-storage-owner.json'),
    JSON.stringify({ pid: 2147483647 }),
  )

  ageDirectory(target)

  assert.equal(
    (await maintainStorage({ ...state, now, apply: true })).deleted.length,
    1,
  )
})

test('screenshots expire by age; attachments, CLI state, skills and all other data survive', async (context) => {
  const state = fixture(context)
  const old = put(
    join(state.directory, 'computer-use-screenshots', randomUUID() + '.jpg'),
    'old',
    8 * day,
  )
  const fresh = put(
    join(state.directory, 'computer-use-screenshots', randomUUID() + '.jpg'),
    'new',
    100,
  )
  const protectedFiles = [
    'cli/codex/sessions/old.jsonl',
    'cli/codex/state_5.sqlite',
    'workspace/attachment.png',
    'skills/mine/SKILL.md',
    'agent.env',
    'package-state/published.json',
    'computer-use-screenshots/user-photo.jpg',
  ]

  for (const name of protectedFiles) {
    put(join(state.directory, name), 'user-data', 60 * day)
  }
  const result = await maintainStorage({ ...state, now, apply: true })

  assert.equal(result.deleted.length, 1)

  assert.equal(existsSync(old), false)

  assert.equal(existsSync(fresh), true)

  for (const name of protectedFiles) {
    assert.equal(readFileSync(join(state.directory, name), 'utf8'), 'user-data')
  }
})

test('screenshot budget removes oldest eligible files while preserving the last day', async (context) => {
  const state = fixture(context)
  const old = put(
    join(state.directory, 'computer-use-screenshots', randomUUID() + '.jpg'),
  )

  truncateSync(old, 257 * 1024 ** 2)

  utimesSync(old, new Date(now - 2 * day), new Date(now - 2 * day))
  const fresh = put(
    join(state.directory, 'computer-use-screenshots', randomUUID() + '.jpg'),
    'fresh',
    100,
  )
  const result = await maintainStorage({ ...state, now, apply: true })

  assert.equal(result.deleted.length, 1)

  assert.equal(existsSync(old), false)

  assert.equal(existsSync(fresh), true)
})

test('links in candidates, allowlisted parents and root never traverse outside', async (context) => {
  const state = fixture(context)
  const outside = join(state.root, 'outside')
  const sentinel = put(join(outside, 'sentinel.txt'))
  const staging = join(
    state.directory,
    'package-staging',
    'release-' + randomUUID(),
  )

  mkdirSync(staging, { recursive: true })

  symlinkSync(
    outside,
    join(staging, 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )

  ageDirectory(staging)
  const linkedParent = join(state.directory, 'computer-use-screenshots')

  symlinkSync(
    outside,
    linkedParent,
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  const result = await maintainStorage({ ...state, now, apply: true })

  assert.equal(result.deleted.length, 0)

  assert.equal(result.errors.length, 2)
  const linkedRoot = join(state.root, 'linked-root')

  symlinkSync(
    state.directory,
    linkedRoot,
    process.platform === 'win32' ? 'junction' : 'dir',
  )

  assert.ok(
    (
      await maintainStorage({
        ...state,
        directory: linkedRoot,
        now,
        apply: true,
      })
    ).errors.length,
  )

  assert.equal(readFileSync(sentinel, 'utf8'), 'payload')
})

test('scheduler starts immediately, serializes work, reports failures and can stop', async () => {
  let calls = 0
  let reports = 0
  let failures = 0
  let release
  const held = new Promise((done) => {
    release = done
  })
  const stop = scheduleStorageMaintenance({
    intervalMs: 5,
    maintain: async ({ apply }) => {
      assert.equal(apply, true)

      calls++

      if (calls === 1) {
        await held

        return {}
      }

      throw new Error('disk unavailable')
    },
    onResult: () => {
      reports++
    },
    onError: () => {
      failures++
    },
  })

  try {
    await new Promise((done) => setTimeout(done, 30))

    assert.equal(calls, 1)

    release()

    await new Promise((done) => setTimeout(done, 30))

    assert.equal(reports, 1)

    assert.ok(failures > 0)
  } finally {
    stop()
  }
  const ended = calls

  await new Promise((done) => setTimeout(done, 20))

  assert.equal(calls, ended)
})
