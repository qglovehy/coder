import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import ts from 'typescript'
import type { useAttachments } from '../src/composables/useAttachments'
import type { PickedAttachment } from '../src/services/attachmentPicker'

/** 运行实际附件草稿逻辑，隔离系统选择器、网络和组件生命周期。
 * @param picker 本次测试的系统选图行为。
 */
function attachmentDrafts(picker: () => Promise<PickedAttachment[]>) {
  const path = new URL('../src/composables/useAttachments.ts', import.meta.url)
  const originalRequire = createRequire(path)
  const compiled = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  const result = { exports: {} as { useAttachments: typeof useAttachments } }
  const mocks: Record<string, unknown> = {
    vue: { ...originalRequire('vue'), onBeforeUnmount: () => {} },
    '../services/attachmentPicker': { pickAttachments: picker },
    '../services/transport': { transport: { resume: async () => {} } },
    '../services/attachments': {},
  }

  new Script(compiled).runInNewContext({
    exports: result.exports,
    module: result,
    Error,
    require: (id: string) => mocks[id] ?? originalRequire(id),
  })

  return result.exports.useAttachments()
}

test('删除图片清除残留的选择错误，同时释放预览', async () => {
  let disposed = 0
  const attachments = attachmentDrafts(async () => {
    throw new Error('无法选择图片，请检查相册权限')
  })

  attachments.add([
    {
      name: '截图.jpg',
      size: 100,
      mime: 'image/jpeg',
      preview: 'preview',
      read: async () => 'data',
      dispose: () => {
        disposed++
      },
    },
  ])

  await attachments.pick('image')

  assert.match(attachments.error.value, new RegExp('无法选择图片'))

  attachments.remove(attachments.files.value[0].key)

  assert.equal(attachments.files.value.length, 0)

  assert.equal(attachments.error.value, '')

  assert.equal(disposed, 1)
})

test('删除一个附件仍保留其余附件的真实上传错误', () => {
  const attachments = attachmentDrafts(async () => [])

  attachments.add(
    ['第一张.jpg', '第二张.jpg'].map((name) => ({
      name,
      size: 100,
      mime: 'image/jpeg',
      preview: '',
      read: async () => 'data',
      dispose: () => {},
    })),
  )
  const [first, second] = attachments.files.value

  first.status = 'error'

  first.error = '第一张读取失败'

  second.status = 'error'

  second.error = '第二张上传失败'

  attachments.error.value = first.error

  attachments.remove('不存在的附件')

  assert.equal(attachments.error.value, first.error)

  attachments.remove(first.key)

  assert.equal(attachments.error.value, second.error)

  attachments.remove(second.key)

  assert.equal(attachments.error.value, '')
})

for (const cancelled of [true, false]) {
  test(`重新选图立即清除旧错误，${cancelled ? '取消' : '失败'}后正确更新提示`, async () => {
    let finish: (() => void) | undefined
    const attachments = attachmentDrafts(
      () =>
        new Promise((resolve, reject) => {
          finish = () => {
            if (cancelled) {
              resolve([])
            } else {
              reject(new Error('新的权限错误'))
            }
          }
        }),
    )

    attachments.error.value = '之前的选图错误'
    const pending = attachments.pick('image')

    assert.equal(attachments.error.value, '')

    assert.equal(attachments.picking.value, true)

    finish!()

    await pending

    assert.equal(attachments.error.value, cancelled ? '' : '新的权限错误')

    assert.equal(attachments.picking.value, false)
  })
}

test('清空上下文后，旧选择器的失败不能重新显示错误', async () => {
  let fail: ((error: Error) => void) | undefined
  const attachments = attachmentDrafts(
    () =>
      new Promise((_resolve, reject) => {
        fail = reject
      }),
  )
  const pending = attachments.pick('image')

  attachments.clear()

  fail!(new Error('旧项目的选图失败'))

  await pending

  assert.equal(attachments.error.value, '')

  assert.equal(attachments.files.value.length, 0)

  assert.equal(attachments.picking.value, false)
})
