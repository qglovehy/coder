import assert from 'node:assert/strict'
import test from 'node:test'
import { CodexAdapter } from '../src/codex/CodexAdapter'
import { CodexRpcClient } from '../src/codex/CodexRpcClient'

test('代理将 CLI 秒级时间转换为毫秒，保留实际耗时并校验缺失字段', () => {
  const adapter = new CodexAdapter(new CodexRpcClient())
  const turn = adapter.turn({
    id: 'turn',
    status: 'completed',
    startedAt: 1700000000,
    completedAt: 1700000188,
    durationMs: 188450,
  })

  assert.equal(turn.startedAt, 1700000000000)

  assert.equal(turn.completedAt, 1700000188000)

  assert.equal(turn.durationMs, 188450)

  assert.equal(
    adapter.turn({ id: 'old', status: 'completed' }).startedAt,
    undefined,
  )
  const invalid = adapter.turn({
    id: 'invalid',
    status: 'completed',
    startedAt: NaN,
    completedAt: -1,
    durationMs: Infinity,
  })

  assert.equal(invalid.startedAt, undefined)

  assert.equal(invalid.completedAt, undefined)

  assert.equal(invalid.durationMs, undefined)

  assert.equal(
    adapter.turn({ id: 'zero', status: 'completed', durationMs: 0 }).durationMs,
    0,
  )
})
