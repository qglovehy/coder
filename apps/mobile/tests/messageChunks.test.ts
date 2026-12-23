import assert from 'node:assert/strict'
import test from 'node:test'
import { MessageChunks } from '@coder/protocol/messageChunks'

test('分块只在完整到达后交付，断线清理后不拼接旧数据', () => {
  const chunks = new MessageChunks()
  const first = {
    type: 'transport.chunk' as const,
    id: 'a',
    index: 0,
    total: 2,
    data: '前半',
  }

  assert.equal(chunks.accept(first), undefined)

  assert.equal(chunks.accept({ ...first, index: 1, data: '后半' }), '前半后半')

  chunks.accept(first)

  chunks.clear()

  assert.throws(() => chunks.accept({ ...first, index: 1 }), new RegExp('顺序'))
})

test('拒绝缺块、交错、过大和无界分块，保留跨分块的 Unicode', () => {
  const chunks = new MessageChunks()
  const first = {
    type: 'transport.chunk' as const,
    id: 'a',
    index: 0,
    total: 2,
    data: '\ud83d',
  }

  assert.throws(
    () => chunks.accept({ ...first, total: Infinity }),
    new RegExp('无效'),
  )

  assert.throws(
    () => chunks.accept({ ...first, data: 'a'.repeat(8193) }),
    new RegExp('无效'),
  )

  assert.equal(chunks.accept(first), undefined)

  assert.throws(
    () => chunks.accept({ ...first, id: 'b', index: 1 }),
    new RegExp('顺序'),
  )

  assert.equal(chunks.accept({ ...first, index: 1, data: '\ude00' }), '😀')
})
