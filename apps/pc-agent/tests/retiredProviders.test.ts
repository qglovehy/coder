import assert from 'node:assert/strict'
import test from 'node:test'
import { apiCliTypes, isApiCliType } from '@coder/protocol/apiConnections'
import { modelCliType } from '../src/api/discovery'
import { managedCliServices } from '../src/services/ManagedCliServices'
import { CliUpdates } from '../src/services/CliUpdates'

test('接入、子服务与更新目录仅提供保留的引擎', () => {
  assert.deepEqual(apiCliTypes, [
    'codex',
    'deepseek',
    'grok',
    'claude',
    'gemini',
  ])

  assert.deepEqual(
    [...managedCliServices({}, 'fixture-token', 8787).services.keys()],
    ['deepseek', 'codex2', 'codex3', 'grok', 'claude', 'gemini'],
  )

  assert.deepEqual(
    new CliUpdates().status().map((state) => state.provider),
    ['codex', 'deepseek', 'grok', 'claude', 'gemini'],
  )

  for (const provider of ['kimi', 'glm']) {
    assert.equal(isApiCliType(provider), false)

    assert.equal(modelCliType(provider + '-model'), undefined)
  }
})
