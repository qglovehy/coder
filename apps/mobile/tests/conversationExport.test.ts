import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import type { Readable } from 'node:stream'
import {
  prepareConversationExport,
  conversationMarkdown,
} from '../src/services/conversationExport'
import type { RemoteConversation } from '../src/types/protocol'
import { exportUtf8 } from '../src/services/exportArchive'

interface Zip extends EventEmitter {
  readEntry: () => void
  openReadStream: (
    entry: unknown,
    callback: (error: Error | null, stream: Readable) => void,
  ) => void
}

/** 用独立 ZIP 读取器核对归档文件名和实际字节，避免只验证自己的编码逻辑。
 * @param data 导出的标准 ZIP。
 */
async function unzip(data: Uint8Array) {
  const yauzl = createRequire(import.meta.url)('yauzl')
  const zip = await new Promise<Zip>((resolve, reject) =>
    yauzl.fromBuffer(
      Buffer.from(data),
      { lazyEntries: true },
      (error: Error | null, value: Zip) =>
        error ? reject(error) : resolve(value),
    ),
  )
  const output = new Map<string, Buffer>()

  await new Promise<void>((resolve, reject) => {
    zip.on('error', reject)

    zip.on('end', resolve)

    zip.on('entry', (entry: { fileName: string }) => {
      zip.openReadStream(entry, (error, stream) => {
        if (error) {
          reject(error)

          return
        }
        const chunks: Buffer[] = []

        stream.on('data', (chunk: Buffer) => chunks.push(chunk))

        stream.on('error', reject)

        stream.on('end', () => {
          output.set(entry.fileName, Buffer.concat(chunks))

          zip.readEntry()
        })
      })
    })

    zip.readEntry()
  })

  return output
}

const thread: RemoteConversation = {
  id: 'thread',
  projectId: 'p',
  name: '导出/中文会话',
  updatedAt: 0,
  turns: Array.from({ length: 120 }, (_, index) => ({
    id: String(index),
    status: 'completed',
    items: [
      { id: 'q' + index, type: 'userMessage', text: '提问 ' + index },
      {
        id: 'a' + index,
        type: 'agentMessage',
        text: '```ts\nconst x = 1\n```\n回复 ' + index,
      },
    ],
  })),
}

test('App 缺少 TextEncoder 时中文、表情和残缺代理字符仍使用标准 UTF-8', (context) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'TextEncoder')!

  Object.defineProperty(globalThis, 'TextEncoder', {
    configurable: true,
    value: undefined,
  })

  context.after(() =>
    Object.defineProperty(globalThis, 'TextEncoder', original),
  )

  const text = '中文 🙂\n𠮷\ud800'

  assert.deepEqual(Buffer.from(exportUtf8(text)), Buffer.from(text, 'utf8'))
})

test('默认导出完整 Markdown，保留首尾轮次和代码，不读取附件', async () => {
  const result = await prepareConversationExport(thread, false, {
    read: async () => thread,
    file: async () => {
      throw new Error('不应读取')
    },
    active: () => true,
  })
  const text = Buffer.from(result.data).toString('utf8')

  assert.ok(result.name.endsWith('.md'))

  assert.ok(!result.name.includes('/'))

  assert.match(text, new RegExp('提问 0\\n'))

  assert.match(text, new RegExp('回复 119\\n'))

  assert.match(text, new RegExp('```ts\\nconst x = 1\\n```'))

  assert.equal((text.match(new RegExp('## 提问', 'g')) || []).length, 120)
})

test('含附件导出 ZIP，图片和文件使用可移植相对路径，缺失原件保留原因', async (context) => {
  const oldUni = Object.getOwnPropertyDescriptor(globalThis, 'uni')

  Object.defineProperty(globalThis, 'uni', {
    configurable: true,
    value: {
      base64ToArrayBuffer: (value: string) =>
        Uint8Array.from(Buffer.from(value, 'base64')).buffer,
    },
  })

  context.after(() => {
    if (oldUni) {
      Object.defineProperty(globalThis, 'uni', oldUni)
    } else {
      Reflect.deleteProperty(globalThis, 'uni')
    }
  })

  const source: RemoteConversation = {
    ...thread,
    turns: [
      {
        id: 't',
        status: 'completed',
        items: [
          {
            id: 'q',
            type: 'userMessage',
            text: '看这些附件',
            attachments: [
              {
                id: 'img',
                name: '截图 [1].png',
                size: 3,
                kind: 'image',
                mime: 'image/png',
              },
              {
                id: 'file',
                name: '../报表.csv',
                size: 3,
                kind: 'file',
                mime: 'text/csv',
              },
              {
                id: 'old',
                name: '旧文件.pdf',
                size: 3,
                kind: 'file',
                mime: 'application/pdf',
                unavailableReason: '原文件已丢失',
              },
            ],
          },
        ],
      },
    ],
  }
  const result = await prepareConversationExport(source, true, {
    read: async () => source,
    file: async () => Buffer.from('abc').toString('base64'),
    active: () => true,
  })
  const files = await unzip(result.data)

  assert.equal(result.missing, 1)

  assert.equal(files.size, 3)

  const markdown = files.get('会话.md')!.toString('utf8')

  assert.match(markdown, new RegExp('!\\[截图'))

  assert.match(markdown, new RegExp('原文件已丢失'))

  for (const [name, bytes] of files) {
    if (name !== '会话.md') {
      assert.ok(name.startsWith('attachments/'))

      assert.ok(!name.split('/').includes('..'))

      assert.equal(bytes.toString(), 'abc')
    }
  }

  assert.match(conversationMarkdown(source), new RegExp('未打包'))
})

test('连接切换和会话归属不匹配时停止导出，不能返回另一台电脑内容', async () => {
  await assert.rejects(
    prepareConversationExport(thread, false, {
      read: async () => thread,
      file: async () => '',
      active: () => false,
    }),
    new RegExp('连接或会话'),
  )

  await assert.rejects(
    prepareConversationExport(thread, false, {
      read: async () => ({ ...thread, projectId: 'other' }),
      file: async () => '',
      active: () => true,
    }),
    new RegExp('连接或会话'),
  )
})
