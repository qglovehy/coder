import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { contextUsage, readStoredContext } from '../src/codex/ContextUsage'

test('历史上下文使用最后一次计数，容忍并发写入残行和缺失窗口', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-context-'))

  context.after(() => {
    if (
      dirname(resolve(directory)) === resolve(tmpdir()) &&
      directory.startsWith(join(tmpdir(), 'coder-context-'))
    ) {
      rmSync(directory, { recursive: true, force: true })
    }
  })
  const path = join(directory, 'rollout.jsonl')

  writeFileSync(
    path,
    'x'.repeat(3 * 1024 * 1024) +
      '\n' +
      JSON.stringify({
        type: 'turn_context',
        payload: { model: 'gpt-6.2-sol' },
      }) +
      '\n' +
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            last_token_usage: { total_tokens: 149000 },
            total_token_usage: { total_tokens: 900000 },
            model_context_window: 258000,
          },
        },
      }) +
      '\n{"type":"event_msg","payload":{"type":"token_count"',
    'utf8',
  )
  const usage = await readStoredContext(path)

  assert.equal(usage?.usedTokens, 149000)

  assert.equal(usage?.contextWindow, 258000)

  assert.equal(usage?.model, 'gpt-6.2-sol')

  assert.equal(await readStoredContext(join(directory, 'missing')), null)

  assert.equal(contextUsage(undefined, 258000), null)

  assert.equal(contextUsage(1, undefined)?.contextWindow, null)

  assert.equal(contextUsage(-1, 258000), null)
})
