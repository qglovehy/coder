import assert from 'node:assert/strict'
import test from 'node:test'
import { CodexAdapter } from '../src/codex/CodexAdapter'
import { CodexRpcClient } from '../src/codex/CodexRpcClient'

const empty =
  'failed to read thread: thread-store internal error: failed to read session metadata: rollout at fixture.jsonl is empty'

test('Codex 日志短暂为空时等待落盘再读取，不向手机返回瞬时存储错误', async (context) => {
  const rpc = new CodexRpcClient()
  let calls = 0
  const expected = { thread: { id: 'thread', cwd: 'fixture', turns: [] } }

  context.mock.method(
    rpc,
    'request',
    async (method: string, params: unknown) => {
      assert.equal(method, 'thread/read')

      assert.deepEqual(params, { threadId: 'thread', includeTurns: true })

      calls += 1

      if (calls < 3) {
        throw new Error(empty)
      }

      return expected
    },
  )

  assert.deepEqual(await new CodexAdapter(rpc).readThread('thread'), expected)

  assert.equal(calls, 3)
})

test('Codex 日志一直为空时有限重试并报告可操作的错误，保留原始原因', async (context) => {
  const rpc = new CodexRpcClient()
  const cause = new Error(empty)
  const request = context.mock.method(rpc, 'request', async () => {
    throw cause
  })

  await assert.rejects(
    new CodexAdapter(rpc).readThread('thread'),
    (error: Error) => {
      assert.match(error.message, new RegExp('会话文件尚未写入内容'))

      assert.equal(error.cause, cause)

      return true
    },
  )

  assert.equal(request.mock.callCount(), 4)
})

test('Codex 其他读取错误直接返回，不重试权限或会话不存在等错误', async (context) => {
  const rpc = new CodexRpcClient()
  const cause = new Error('permission denied')
  const request = context.mock.method(rpc, 'request', async () => {
    throw cause
  })

  await assert.rejects(new CodexAdapter(rpc).readThread('thread'), cause)

  assert.equal(request.mock.callCount(), 1)
})
