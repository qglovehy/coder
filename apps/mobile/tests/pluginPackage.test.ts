import assert from 'node:assert/strict'
import test from 'node:test'
import { uploadPluginPackage } from '../src/services/pluginPackage'
import type { PickedAttachment } from '../src/services/attachmentPicker'

/** 构造已选择文件，不访问实际账号或电脑文件。
 * @param bytes 模拟 ZIP 字节。
 */
function picked(bytes: Buffer): PickedAttachment {
  return {
    name: '工具.zip',
    size: bytes.length,
    mime: 'application/zip',
    preview: '',
    read: async () => bytes.toString('base64'),
    dispose: () => {},
  }
}

test('插件包按消息限制分块传输，保持字节顺序且完成后只安装一次', async () => {
  const bytes = Buffer.alloc(180_001, 137)
  const chunks: Buffer[] = []
  const progress: number[] = []
  let finishes = 0
  let offset = 0

  await uploadPluginPackage(
    picked(bytes),
    async (action, payload) => {
      const input = payload as { data: string; offset: number }

      if (action.endsWith('.begin')) {
        return { id: 'id' }
      }

      if (action.endsWith('.chunk')) {
        assert.equal(input.offset, offset)

        assert.ok(JSON.stringify(payload).length < 256 * 1024)

        const chunk = Buffer.from(input.data, 'base64')

        chunks.push(chunk)

        offset += chunk.length

        return { offset }
      }

      finishes++

      return []
    },
    (value) => progress.push(value),
  )

  assert.deepEqual(Buffer.concat(chunks), bytes)

  assert.equal(finishes, 1)

  assert.equal(progress.at(-1), 100)
})

test('无效插件文件不上传，失败取消临时上传且保留原始错误', async () => {
  const actions: string[] = []
  const file = picked(Buffer.from('zip'))

  await assert.rejects(
    uploadPluginPackage(
      { ...file, name: 'index.mjs' },
      async () => {
        throw new Error('不得上传')
      },
      () => {},
    ),
    new RegExp('ZIP'),
  )

  await assert.rejects(
    uploadPluginPackage(
      file,
      async (action) => {
        actions.push(action)

        if (action.endsWith('.begin')) {
          return { id: 'id' }
        }

        throw new Error('网络中断')
      },
      () => {},
    ),
    new RegExp('网络中断'),
  )

  assert.deepEqual(actions, [
    'plugins.install.begin',
    'plugins.install.chunk',
    'plugins.install.cancel',
  ])
})
