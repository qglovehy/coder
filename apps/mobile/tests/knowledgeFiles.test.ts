import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import test from 'node:test'
import {
  restoreKnowledgeFile,
  saveKnowledgeFile,
} from '../src/services/knowledgeFiles'
import { transport } from '../src/services/transport'

for (const backup of [true, false]) {
  const prefix = backup ? 'knowledge.backup' : 'knowledge.file'

  test(prefix + ' 多块上传不超过连接上限，末块内容完整', async (context) => {
    const bytes = randomBytes(539695)
    const file = {
      name: backup ? '个人知识库.zip' : '资料.pdf',
      size: bytes.length,
      mime: backup ? 'application/zip' : 'application/pdf',
      preview: '',
      read: async () => bytes.toString('base64'),
      /** 释放知识库测试资源。 */
      dispose() {},
    }
    const id = randomUUID()
    let offset = 0
    let finished = false

    context.mock.method(
      transport,
      'request',
      async (action: string, payload: Record<string, unknown>) => {
        const request = JSON.stringify({
          version: 1,
          type: 'request',
          requestId: randomUUID(),
          action,
          payload,
        })

        assert.ok(
          Buffer.byteLength(request) <= 256 * 1024,
          action + ' 超出 256 KiB',
        )

        if (action === prefix + 'Begin') {
          return { id }
        }

        assert.equal(payload.id, id)

        if (action === prefix + 'Chunk') {
          assert.equal(payload.offset, offset)
          const chunk = Buffer.from(String(payload.data), 'base64')

          assert.deepEqual(chunk, bytes.subarray(offset, offset + chunk.length))

          offset += chunk.length

          return { offset }
        }

        assert.equal(action, prefix + (backup ? 'Restore' : 'Finish'))

        assert.equal(offset, bytes.length)

        finished = true

        return { id }
      },
    )

    if (backup) {
      await restoreKnowledgeFile(file, () => {})
    } else {
      await saveKnowledgeFile(file, {}, () => {})
    }

    assert.ok(finished)
  })
}
