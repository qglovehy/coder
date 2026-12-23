import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import ts from 'typescript'
import type * as DraftFiles from '../src/services/draftFiles'

/** 编译并执行实际平台分支，隔离设备文件系统与浏览器数据库。
 * @param platform 要验证的 App 或 H5 平台。
 * @param globals 平台文件或数据库 API。
 */
function fileService(platform: 'app' | 'h5', globals: Record<string, unknown>) {
  const path = new URL('../src/services/draftFiles.ts', import.meta.url)
  const originalRequire = createRequire(path)
  const { initPreContext, preJs } = originalRequire(
    '@dcloudio/uni-cli-shared/dist/preprocess',
  )

  initPreContext(platform)
  const source = preJs(readFileSync(path, 'utf8'), path.pathname)
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText
  const module = { exports: {} as typeof DraftFiles }
  const mocks: Record<string, unknown> = {
    './attachmentPicker': {
      nativeAttachment: (
        path: string,
        name: string,
        size: number,
        mime: string,
      ) => ({
        path,
        name,
        size,
        mime,
        preview: path,
        read: async () => 'YWJj',
        dispose: () => {},
      }),
      browserAttachments: (files: File[]) =>
        files.map((file) => ({
          name: file.name,
          size: file.size,
          mime: file.type,
          preview: 'blob:preview',
          read: async () =>
            Buffer.from(await file.arrayBuffer()).toString('base64'),
          dispose: () => {},
        })),
    },
    './resourceFiles': {
      cacheResourceFile: () => assert.fail('原生附件必须直接复制文件'),
    },
  }

  new Script(compiled).runInNewContext({
    exports: module.exports,
    module,
    require: (id: string) => mocks[id] ?? originalRequire(id),
    Error,
    Blob,
    File,
    ...globals,
  })

  return module.exports
}

test('App 草稿复制到私有目录，不读取大文件进配置，并可恢复与安全删除', async () => {
  const calls: string[] = []
  let size = 3
  const service = fileService('app', {
    plus: {
      io: {
        resolveLocalFileSystemURL: (
          path: string,
          success: (entry: unknown) => void,
        ) => {
          calls.push(path)

          if (path === '_doc/') {
            success({
              getDirectory: (
                name: string,
                options: { create: boolean },
                done: (directory: object) => void,
              ) => {
                assert.equal(name, 'composer-drafts')

                assert.equal(options.create, true)

                done({ privateDirectory: true })
              },
            })
          } else if (path === '_temp/picked.png') {
            success({
              copyTo: (
                directory: { privateDirectory: boolean },
                name: string,
                done: (entry: unknown) => void,
              ) => {
                assert.ok(directory.privateDirectory)

                done({ toLocalURL: () => '_doc/composer-drafts/' + name })
              },
            })
          } else {
            success({
              getMetadata: (done: (metadata: { size: number }) => void) =>
                done({ size }),
              remove: (done: () => void) => done(),
            })
          }
        },
      },
    },
  })
  const reference = await service.saveDraftFile({
    path: '_temp/picked.png',
    name: '图片.png',
    size: 3,
    mime: 'image/png',
    preview: '_temp/picked.png',
    read: async () => assert.fail('不能读取大段 base64'),
    dispose: () => {},
  })

  assert.equal(reference.kind, 'app')

  assert.match(reference.id, new RegExp('^_doc\\/composer-drafts\\/'))
  const metadata = {
    key: 'image',
    name: '图片.png',
    size: 3,
    mime: 'image/png',
    reference,
  }
  const loaded = await service.loadDraftFile(metadata)

  assert.equal(loaded.preview, reference.id)

  assert.equal(await loaded.read(), 'YWJj')

  size = 4

  await assert.rejects(service.loadDraftFile(metadata), new RegExp('大小异常'))

  await service.deleteDraftFile(reference)
  const before = calls.length

  await assert.rejects(
    service.deleteDraftFile({ kind: 'app', id: '_doc/other.txt' }),
    new RegExp('不属于'),
  )

  await assert.rejects(
    service.deleteDraftFile({
      kind: 'app',
      id: '_doc/composer-drafts/../other.txt',
    }),
    new RegExp('不属于'),
  )

  assert.equal(calls.length, before)
})

test('H5 草稿保存 Blob 到 IndexedDB 并等待事务提交，重开可读取及删除', async () => {
  const disk = new Map<string, Blob>()
  let commits = 0
  let closed = 0
  const service = fileService('h5', {
    indexedDB: {
      open: () => {
        const request = {
          onsuccess: undefined as undefined | (() => void),
          result: {
            close: () => {
              closed++
            },
            transaction: (_name: string, mode: string) => {
              const transaction = {
                oncomplete: undefined as undefined | (() => void),
                objectStore: () => ({
                  put: (blob: Blob, id: string) => {
                    assert.equal(mode, 'readwrite')

                    disk.set(id, blob)

                    return {}
                  },
                  get: (id: string) => ({ result: disk.get(id) }),
                  delete: (id: string) => {
                    disk.delete(id)

                    return {}
                  },
                }),
              }

              queueMicrotask(() => {
                commits++

                transaction.oncomplete!()
              })

              return transaction
            },
          },
        }

        queueMicrotask(() => request.onsuccess!())

        return request
      },
    },
  })
  const blob = new Blob(['abc'], { type: 'image/png' })
  const reference = await service.saveDraftFile({
    blob,
    name: '图片.png',
    size: 3,
    mime: 'image/png',
    preview: '',
    read: async () => assert.fail('不序列化 Blob'),
    dispose: () => {},
  })

  assert.equal(reference.kind, 'h5')

  assert.equal(commits, 1)

  assert.equal(closed, 1)

  assert.equal(disk.get(reference.id), blob)
  const restored = await service.loadDraftFile({
    key: 'image',
    name: '图片.png',
    size: 3,
    mime: 'image/png',
    reference,
  })

  assert.equal(await restored.read(), 'YWJj')

  assert.equal(restored.durable?.id, reference.id)

  await service.deleteDraftFile(reference)

  assert.equal(disk.size, 0)

  await assert.rejects(
    service.loadDraftFile({
      key: 'image',
      name: '图片.png',
      size: 3,
      mime: 'image/png',
      reference,
    }),
    new RegExp('丢失'),
  )

  assert.equal(commits, closed)
})
