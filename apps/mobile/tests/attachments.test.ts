import assert from 'node:assert/strict'
import test from 'node:test'
import { transport } from '../src/services/transport'
import {
  uploadAttachment,
  readAttachmentImage,
  readAttachmentBase64,
} from '../src/services/attachments'
import type { RemoteAttachment } from '../src/types/protocol'
import {
  attachmentLimits,
  attachmentMarker,
  splitAttachmentText,
} from '@coder/protocol/attachments'

test('导入附件已失效时保留实际原因，不请求图片或文档分块', async (context) => {
  const request = context.mock.method(transport, 'request', async () => {
    throw new Error('不应发出请求')
  })
  const file: RemoteAttachment = {
    id: 'expired',
    name: '旧截图.png',
    size: 0,
    mime: 'image/png',
    kind: 'image',
    unavailableReason: '原文件已移动或删除',
  }

  await assert.rejects(
    readAttachmentImage('project', file),
    new RegExp('原文件已移动或删除'),
  )

  await assert.rejects(
    readAttachmentBase64('project', file),
    new RegExp('原文件已移动或删除'),
  )

  assert.equal(request.mock.callCount(), 0)
})

test('upload keeps frames below relay limit and cancellation prevents finish', async () => {
  const original = transport.request
  const bytes = Buffer.alloc(180001, 73)
  const file: RemoteAttachment = {
    id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    name: '图片.png',
    size: bytes.length,
    mime: 'image/png',
    kind: 'image',
  }
  let chunks: Buffer[] = []
  let finished = false
  let cancellations = 0
  let cancelled = false
  const progress: number[] = []

  transport.request = (async (
    action: string,
    payload: Record<string, unknown> = {},
  ) => {
    assert.ok(
      Buffer.byteLength(JSON.stringify({ action, payload })) < 256 * 1024,
    )

    if (action === 'attachment.begin') {
      return { id: file.id }
    }

    if (action === 'attachment.chunk') {
      assert.equal(
        payload.offset,
        chunks.reduce((sum, chunk) => sum + chunk.length, 0),
      )

      chunks.push(Buffer.from(String(payload.data), 'base64'))

      return { offset: chunks.reduce((sum, chunk) => sum + chunk.length, 0) }
    }

    if (action === 'attachment.finish') {
      finished = true

      return file
    }

    if (action === 'attachment.cancel') {
      cancellations++

      return { cancelled: true }
    }

    throw new Error(action)
  }) as typeof transport.request

  try {
    await uploadAttachment(
      'project',
      file,
      bytes.toString('base64'),
      () => cancelled,
      (value) => progress.push(value),
    )

    assert.deepEqual(Buffer.concat(chunks), bytes)

    assert.equal(progress.at(-1), 100)

    assert.equal(finished, true)

    chunks = []

    finished = false

    await assert.rejects(
      uploadAttachment(
        'project',
        file,
        bytes.toString('base64'),
        () => cancelled,
        () => {
          cancelled = true
        },
      ),
      new RegExp('取消'),
    )

    assert.equal(finished, false)

    assert.equal(cancellations, 1)
  } finally {
    transport.request = original
  }
})

test('historical image chunks preserve bytes and metadata hides computer paths', async () => {
  const original = transport.request
  const bytes = Buffer.alloc(200001, 61)
  const file: RemoteAttachment = {
    id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    name: '图片.png',
    size: bytes.length,
    mime: 'image/png',
    kind: 'image',
  }

  transport.request = (async (
    action: string,
    payload: Record<string, unknown> = {},
  ) => {
    assert.equal(action, 'attachment.read')
    const offset = Number(payload.offset)
    const end = Math.min(
      offset + Math.floor(attachmentLimits.chunkBytes / 3) * 3,
      bytes.length,
    )

    return { data: bytes.subarray(offset, end).toString('base64'), offset: end }
  }) as typeof transport.request

  try {
    const url = await readAttachmentImage('project', file)

    assert.deepEqual(Buffer.from(url.split(',')[1], 'base64'), bytes)
    const result = splitAttachmentText(
      '分析图片' +
        attachmentMarker +
        JSON.stringify([
          { ...file, path: 'C:/private/file.png', projectId: 'project' },
        ]) +
        '\n</coder_attachments>',
    )

    assert.equal(result.text, '分析图片')

    assert.deepEqual(result.attachments, [file])

    assert.equal(splitAttachmentText('普通文字').text, '普通文字')
  } finally {
    transport.request = original
  }
})

test('历史图片分页拒绝 NaN、停滞和越界偏移，不能无限循环或返回残缺图片', async (context) => {
  const file: RemoteAttachment = {
    id: 'image',
    name: '图片.png',
    size: 100,
    mime: 'image/png',
    kind: 'image',
  }

  for (const offset of [NaN, Infinity, 0, -1, 101]) {
    const request = context.mock.method(transport, 'request', async () => ({
      offset,
      data: 'YWJj',
    }))

    await assert.rejects(
      readAttachmentImage('project', file),
      new RegExp('未完成'),
    )

    assert.equal(request.mock.callCount(), 1)

    request.mock.restore()
  }

  await assert.rejects(
    readAttachmentImage('project', { ...file, size: NaN }),
    new RegExp('不是可预览图片'),
  )
})
