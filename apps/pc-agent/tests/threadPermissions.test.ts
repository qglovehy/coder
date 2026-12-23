import assert from 'node:assert/strict'
import test from 'node:test'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ThreadPermissions,
  permissionMode,
} from '../src/services/ThreadPermissions'
import { CodexAdapter } from '../src/codex/CodexAdapter'
import { CodexRpcClient } from '../src/codex/CodexRpcClient'

test('会话权限默认完全访问，各会话与账号独立保存，重启后保留选择', (context) => {
  const root = mkdtempSync(join(tmpdir(), 'thread-permissions-'))

  context.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'account-a.json')
  const store = new ThreadPermissions(file)

  assert.equal(store.get('old-session'), 'full')

  assert.equal(permissionMode(undefined), 'full')

  store.set('session-a', 'ask')

  assert.equal(store.get('session-b'), 'full')

  assert.equal(new ThreadPermissions(file).get('session-a'), 'ask')

  assert.equal(
    new ThreadPermissions(join(root, 'account-b.json')).get('session-a'),
    'full',
  )

  const stored = readFileSync(file, 'utf8')

  assert.throws(() => store.set('session-a', 'unknown'), new RegExp('无效'))

  assert.equal(readFileSync(file, 'utf8'), stored)

  store.set('session-a', 'full')

  assert.equal(new ThreadPermissions(file).get('session-a'), 'full')

  writeFileSync(file, '{"session-a":"unknown"}', 'utf8')

  assert.throws(() => new ThreadPermissions(file), new RegExp('无效'))
})

test('权限保存失败不改变内存权限', (context) => {
  const root = mkdtempSync(join(tmpdir(), 'thread-permission-failure-'))

  context.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'permissions.json')
  const store = new ThreadPermissions(file)

  mkdirSync(file)

  assert.throws(() => store.set('session', 'ask'))

  assert.equal(store.get('session'), 'full')
})

test('Codex 新任务和恢复按会话选择实际权限，询问模式不继承完全访问', async (context) => {
  const rpc = new CodexRpcClient()
  const requests: { method: string; params: Record<string, unknown> }[] = []

  context.mock.method(
    rpc,
    'request',
    async (method: string, params: Record<string, unknown>) => {
      requests.push({ method, params })

      return {
        thread: { id: 'session', cwd: process.cwd(), turns: [] },
        turn: { id: 'turn', items: [], status: 'inProgress' },
      }
    },
  )
  const adapter = new CodexAdapter(rpc)

  for (const mode of ['ask', 'full'] as const) {
    await adapter.resumeThread('session', process.cwd(), '', false, mode)

    await adapter.startTurn(
      'session',
      'test',
      undefined,
      undefined,
      [],
      [],
      false,
      mode,
    )
  }

  assert.deepEqual(
    requests
      .filter((item) => item.method === 'thread/resume')
      .map((item) => [item.params.sandbox, item.params.approvalPolicy]),
    [
      ['read-only', 'on-request'],
      ['danger-full-access', 'never'],
    ],
  )

  assert.deepEqual(
    requests
      .filter((item) => item.method === 'turn/start')
      .map((item) => [item.params.sandboxPolicy, item.params.approvalPolicy]),
    [
      [{ type: 'readOnly' }, 'on-request'],
      [{ type: 'dangerFullAccess' }, 'never'],
    ],
  )
})
