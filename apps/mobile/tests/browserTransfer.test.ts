import assert from 'node:assert/strict'
import test from 'node:test'
import {
  captureBrowserTransfer,
  LocalImageTransferError,
  readBrowserClipboardText,
  normalizeTransferredFile,
  readBrowserTransfer,
} from '../src/services/browserTransfer'

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])

test('独立剪贴板文字读取不依赖文件粘贴事件暴露 text/plain', async (context) => {
  const clipboard = { readText: async () => 'L1Y🌙\n聊天文字' }

  context.mock.getter(globalThis, 'navigator', () => ({ clipboard }))

  assert.equal(await readBrowserClipboardText(), 'L1Y🌙\n聊天文字')

  context.mock.method(clipboard, 'readText', async () => '')

  assert.equal(await readBrowserClipboardText(), '')
})

test('独立剪贴板读取无 API、权限拒绝与超时均明确结束', async (context) => {
  context.mock.getter(globalThis, 'navigator', () => ({ clipboard: undefined }))

  await assert.rejects(
    readBrowserClipboardText(),
    new RegExp('HTTPS 或 localhost'),
  )
  const clipboard = {
    readText: async (): Promise<string> => {
      throw new Error('NotAllowedError')
    },
  }

  context.mock.getter(globalThis, 'navigator', () => ({ clipboard }))

  await assert.rejects(
    readBrowserClipboardText(),
    new RegExp('允许浏览器读取剪贴板'),
  )

  context.mock.timers.enable({ apis: ['setTimeout'] })

  context.mock.method(
    clipboard,
    'readText',
    () => new Promise<string>(() => {}),
  )
  const pending = assert.rejects(readBrowserClipboardText(), new RegExp('超时'))

  context.mock.timers.tick(15_000)

  await pending
})

/** 提供桌面拖放的文件、条目及图片链接。
 * @param files 浏览器文件列表。
 * @param items 文件条目列表。
 * @param strings 同步读取的拖放格式。
 */
function transfer(
  files: File[] = [],
  items: File[] = [],
  strings: Record<string, string> = {},
) {
  return {
    files,
    items: items.map((file) => ({ kind: 'file', getAsFile: () => file })),
    getData: (format: string) => strings[format] || '',
  } as unknown as DataTransfer
}

test('微信临时图片仅通过 items 提供时仍能读取，根据实际内容补全 MIME 和文件名', async () => {
  const file = new File([png], '微信临时.dat', {
    type: 'application/octet-stream',
  })
  const data = transfer([], [file])
  const captured = captureBrowserTransfer(data)

  assert.equal(captured.files.length, 1)

  data.getData = () => {
    throw new Error('拖放事件结束后不能读取')
  }
  const result = await readBrowserTransfer(captured)

  assert.equal(result[0].name, '微信临时.png')

  assert.equal(result[0].type, 'image/png')

  assert.equal(result[0].size, png.byteLength)
})

test('标准拖放不重复添加 files/items 中的同一文件，普通文档保留原名和 MIME', async () => {
  const file = new File(['document'], '文档.txt', { type: 'text/plain' })
  const captured = captureBrowserTransfer(transfer([file], [file]))

  assert.equal(captured.files.length, 1)

  assert.equal((await readBrowserTransfer(captured))[0], file)
})

test('PNG/JPEG/GIF/WebP 临时文件根据签名识别，扩展名不覆盖实际图片类型', async () => {
  const samples = [
    [png, 'image/png', '.png'],
    [new Uint8Array([255, 216, 255, 0]), 'image/jpeg', '.jpg'],
    [new TextEncoder().encode('GIF89a0000'), 'image/gif', '.gif'],
    [new TextEncoder().encode('RIFF0000WEBP0000'), 'image/webp', '.webp'],
  ] as const

  for (const [bytes, mime, extension] of samples) {
    const result = await normalizeTransferredFile(new File([bytes], '图片.dat'))

    assert.equal(result.type, mime)

    assert.equal(result.name, '图片' + extension)
  }
})

test('DownloadURL 与 uri-list 传同一图片只读取一次，数据图片可转换为真实附件', async () => {
  const url = 'data:image/png;base64,' + Buffer.from(png).toString('base64')
  const captured = captureBrowserTransfer(
    transfer([], [], {
      DownloadURL: 'image/png:微信图片.dat:' + url,
      'text/uri-list': '# image\r\n' + url,
    }),
  )

  assert.equal(captured.images.length, 1)
  const files = await readBrowserTransfer(captured)

  assert.equal(files[0].name, '微信图片.png')

  assert.equal(files[0].type, 'image/png')
})

test('本地图片路径返回专用错误，不发出请求或生成空附件', async (context) => {
  const request = context.mock.method(globalThis, 'fetch')

  for (const url of ['file:///C:/WeChat/image.jpg', 'C:\\WeChat\\image.jpg']) {
    await assert.rejects(
      readBrowserTransfer(
        captureBrowserTransfer(transfer([], [], { 'text/plain': url })),
      ),
      LocalImageTransferError,
    )
  }

  assert.equal(request.mock.callCount(), 0)

  await assert.rejects(
    readBrowserTransfer({ files: [], images: [] }),
    new RegExp('未收到可读取'),
  )

  await assert.rejects(
    normalizeTransferredFile(new File([], 'empty.png')),
    new RegExp('为空'),
  )

  await assert.rejects(
    normalizeTransferredFile(new File(['not an image'], 'fake.png'), true),
    new RegExp('不是可读取'),
  )
})

test('远程图片跨域失败、HTTP 错误及超限均明确结束，不把错误响应当图片', async (context) => {
  const request = context.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('CORS')
  })
  const data = {
    files: [],
    images: [{ url: 'https://example.test/image', name: '' }],
  }

  await assert.rejects(readBrowserTransfer(data), new RegExp('跨域限制'))

  request.mock.mockImplementation(
    async () => new Response('denied', { status: 403 }),
  )

  await assert.rejects(readBrowserTransfer(data), new RegExp('HTTP 403'))

  request.mock.mockImplementation(
    async () =>
      new Response('large', {
        headers: { 'content-length': String(21 * 1024 * 1024) },
      }),
  )

  await assert.rejects(readBrowserTransfer(data), new RegExp('超过 20 MB'))

  await assert.rejects(
    readBrowserTransfer({
      files: Array.from({ length: 9 }, () => new File([png], 'image.png')),
      images: [],
    }),
    new RegExp('最多添加 8'),
  )
})
