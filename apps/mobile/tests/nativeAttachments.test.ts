import assert from 'node:assert/strict'
import test from 'node:test'
import { readNativeAttachment } from '../src/services/nativeAttachmentReader'
import { cacheAndroidAttachment } from '../src/services/androidAttachmentCache'
import { copyNativeImage } from '../src/services/nativeImageClipboard'

Object.defineProperty(globalThis, 'plus', {
  value: undefined,
  writable: true,
  configurable: true,
})

test('Android 和 iOS 将原始图片写入系统剪贴板，保留 MIME 和内容', async (context) => {
  const image = 'data:image/png;base64,iVBORw0KGgo='
  const bytes = Buffer.from('iVBORw0KGgo=', 'base64')
  const calls: unknown[][] = []
  const invoke = context.mock.fn((object: string, method: string, ...args: unknown[]) => {
    calls.push([object, method, ...args])

    return {
      createTempFile: 'cache-image',
      getPackageName: 'com.coder.app',
      getExternalCacheDir: 'cache',
      decode: bytes,
      getContentResolver: 'resolver',
      getUriForFile: 'content://com.coder.app.dc.fileprovider/cache/image.png',
      getType: 'image/png',
      newUri: 'image-clip',
      getSystemService: 'android-clipboard',
      alloc: 'byte-container',
      'initWithBase64EncodedString:options:': 'image-data',
      'imageWithData:': 'image',
      generalPasteboard: 'ios-clipboard',
    }[method]
  })
  const os = { name: 'Android' }

  globalThis.plus = {
    os,
    android: { invoke, runtimeMainActivity: () => 'activity', newObject: () => 'output' },
    ios: { invoke, deleteObject: () => {} },
  } as unknown as typeof plus

  context.after(() => {
    Reflect.set(globalThis, 'plus', undefined)
  })

  await copyNativeImage(image, 'image.png')

  assert.ok(calls.some(([, method, ...args]) =>
    method === 'createTempFile' && args[1] === '.png'))

  assert.ok(calls.some(([object, method, arg]) =>
    object === 'output' && method === 'write' && arg === bytes))

  assert.deepEqual(calls.at(-1), ['android-clipboard', 'setPrimaryClip', 'image-clip'])

  os.name = 'iOS'

  await copyNativeImage(image, 'image.png')

  assert.deepEqual(calls.at(-1), ['ios-clipboard', 'setImage:', 'image'])
})

/** 创建文件读取替身，验证 App 回调格式与失败顺序。
 * @param context 当前测试上下文。
 * @param size 文件实际大小。
 * @param read 原生读取事件触发函数。
 */
function mockReader(
  context: test.TestContext,
  size: number,
  read: (reader: Reader) => void,
) {
  context.after(() => {
    Object.defineProperty(globalThis, 'plus', {
      value: undefined,
      writable: true,
      configurable: true,
    })
  })

  Object.defineProperty(globalThis, 'plus', {
    value: {
      io: {
        resolveLocalFileSystemURL: (
          _path: string,
          success: (entry: unknown) => void,
        ) => {
          success({
            file: (callback: (file: unknown) => void) => callback({ size }),
          })
        },
        FileReader: class extends Reader {
          /** 触发测试所需的原生回调。 */
          readAsDataURL() {
            read(this)
          }
        },
      },
    },
    writable: true,
    configurable: true,
  })
}

class Reader {
  result = ''
  error = 0
  onload?: (event: unknown) => void
  onloadend?: (event: unknown) => void
  onerror?: (event: unknown) => void
  onabort?: (event: unknown) => void

  /** 模拟原生读取取消。 */
  abort() {
    this.onabort?.({})
  }
}

test('native reader accepts Data URL, reader.result and wrapped Base64', async (context) => {
  for (const format of ['data-url', 'reader-result', 'base64']) {
    const data = Buffer.from('兼容环境图片数据')
    const base64 = data.toString('base64')

    mockReader(context, data.length, (reader) => {
      if (format === 'reader-result') {
        reader.result = `data:image/png;base64,${base64}`

        reader.onload?.({})

        reader.onloadend?.({})
      } else {
        reader.onload?.({ target: {} })

        reader.onloadend?.({
          target: {
            result:
              format === 'data-url'
                ? `data:image/png;base64,${base64}`
                : base64 + '\n',
          },
        })
      }
    })

    assert.equal(await readNativeAttachment('_doc/test.png'), base64)
  }
})

test('native reader retains error code and rejects truncated bytes', async (context) => {
  mockReader(context, 8, (reader) => {
    reader.error = 4

    reader.onerror?.({ target: { code: 4 } })

    reader.onloadend?.({ target: { result: '' } })
  })

  await assert.rejects(
    readNativeAttachment('_doc/test.png'),
    new RegExp('文件读取失败（错误码 4）'),
  )

  mockReader(context, 8, (reader) => {
    reader.onloadend?.({ target: { result: 'data:image/png;base64,YWJj' } })
  })

  await assert.rejects(
    readNativeAttachment('_doc/test.png'),
    new RegExp('读取不完整'),
  )
})

test('native reader aborts on timeout without waiting forever', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })

  mockReader(context, 8, () => {})
  const pending = assert.rejects(
    readNativeAttachment('_doc/test.png'),
    new RegExp('读取超时'),
  )

  context.mock.timers.tick(15000)

  await pending
})

for (const scheme of ['content', 'file']) {
  test(`Android ${scheme} URI copies images and documents into private storage`, (context) => {
    const uri = { id: 'content-uri' }
    const stream = { id: 'stream' }
    const channel = { id: 'channel' }
    const target = { id: 'target' }
    const output = { id: 'output' }
    const closed: unknown[] = []
    let transferred = false
    let copiedPath = ''
    let metadataCalls = 0

    context.after(() => {
      Object.defineProperty(globalThis, 'plus', {
        value: undefined,
        writable: true,
        configurable: true,
      })
    })

    Object.defineProperty(globalThis, 'plus', {
      value: {
        io: { convertLocalFileSystemURL: () => '/private/doc/' },
        android: {
          runtimeMainActivity: () => ({}),
          newObject: (name: string, path: unknown) => {
            if (name === 'java.io.FileOutputStream') {
              return output
            }

            copiedPath = String(path)

            return { id: 'file' }
          },
          invoke: (_object: unknown, method: string, ...args: unknown[]) => {
            if (method === 'query' || method === 'getType') {
              metadataCalls++

              throw new Error('Provider does not support metadata')
            }

            if (method === 'getScheme') {
              return scheme
            }

            if (method === 'openInputStream') {
              assert.equal(args[0], uri)

              return stream
            }

            if (method === 'newChannel') {
              return channel
            }

            if (method === 'getChannel') {
              return target
            }

            if (method === 'transferFrom') {
              const count = transferred ? 0 : 12

              transferred = true

              return count
            }

            if (method === 'length') {
              return 12
            }

            if (method === 'close') {
              closed.push(_object)
            }

            return true
          },
        },
      },
      writable: true,
      configurable: true,
    })
    const name = scheme === 'content' ? '图片.png' : '文档.pdf'
    const result = cacheAndroidAttachment(uri, name)

    assert.equal(result.size, 12)

    assert.equal(result.name, name)

    assert.equal(metadataCalls, scheme === 'content' ? 2 : 0)

    assert.ok(result.path.startsWith('/private/doc/codex-attachment-cache/'))

    assert.equal(result.path, copiedPath)

    assert.deepEqual(closed, [stream, output])
  })
}
