import assert from 'node:assert/strict'
import test from 'node:test'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acquireAcpLock } from '../src/acp/AcpAgentLock'

test('旧 ACP 锁的 PID 被复用时自动恢复，不终止占用该 PID 的其他进程', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'acp-reused-pid-'))
  const path = join(directory, 'agent.lock')

  context.after(() => rmSync(directory, { recursive: true, force: true }))

  writeFileSync(path, JSON.stringify({ pid: process.pid, owner: 'old-kimi' }))

  utimesSync(path, new Date(0), new Date(0))
  const inspected: number[] = []
  const release = acquireAcpLock(directory, (pid) => {
    inspected.push(pid)

    return Date.now() - 1000
  })

  assert.deepEqual(inspected, [process.pid])
  const stored = JSON.parse(readFileSync(path, 'utf8'))

  assert.equal(stored.pid, process.pid)

  assert.notEqual(stored.owner, 'old-kimi')

  assert.doesNotThrow(() => process.kill(process.pid, 0))

  assert.equal(existsSync(path + '.acquire'), false)

  release()

  assert.equal(existsSync(path), false)
})

test('仍然运行的 ACP 实例不能被抢占，无法确认进程身份时保留锁', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'acp-live-pid-'))
  const path = join(directory, 'agent.lock')

  context.after(() => rmSync(directory, { recursive: true, force: true }))
  const release = acquireAcpLock(directory)
  const original = readFileSync(path, 'utf8')

  for (const inspect of [() => Date.now() - 60000, () => undefined]) {
    assert.throws(
      () => acquireAcpLock(directory, inspect),
      new RegExp('已有代理运行'),
    )

    assert.equal(readFileSync(path, 'utf8'), original)

    assert.equal(existsSync(path + '.acquire'), false)
  }

  assert.throws(
    () =>
      acquireAcpLock(directory, () => {
        throw new Error('access denied')
      }),
    new RegExp('无法检查 ACP 代理锁'),
  )

  assert.equal(readFileSync(path, 'utf8'), original)

  assert.equal(existsSync(path + '.acquire'), false)

  release()
})

test('ACP 释放锁只清理自己的记录，损坏的锁不会被覆盖', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'acp-lock-owner-'))
  const path = join(directory, 'agent.lock')

  context.after(() => rmSync(directory, { recursive: true, force: true }))
  const release = acquireAcpLock(directory)
  const replacement = JSON.stringify({
    pid: process.pid,
    owner: 'another-owner',
  })

  writeFileSync(path, replacement)

  release()

  assert.equal(readFileSync(path, 'utf8'), replacement)

  writeFileSync(path, JSON.stringify({ pid: -1 }))

  assert.throws(() => acquireAcpLock(directory), new RegExp('代理锁损坏'))

  assert.equal(readFileSync(path, 'utf8'), JSON.stringify({ pid: -1 }))
})

if (process.platform === 'win32') {
  test('Windows 使用实际进程创建时间识别旧版锁的 PID 复用', (context) => {
    const directory = mkdtempSync(join(tmpdir(), 'acp-windows-pid-'))
    const path = join(directory, 'agent.lock')

    context.after(() => rmSync(directory, { recursive: true, force: true }))

    writeFileSync(
      path,
      JSON.stringify({ pid: process.pid, owner: 'legacy-kimi' }),
    )

    utimesSync(path, new Date(0), new Date(0))

    const release = acquireAcpLock(directory)

    assert.notEqual(JSON.parse(readFileSync(path, 'utf8')).owner, 'legacy-kimi')

    assert.throws(() => acquireAcpLock(directory), new RegExp('已有代理运行'))

    release()
  })
}
