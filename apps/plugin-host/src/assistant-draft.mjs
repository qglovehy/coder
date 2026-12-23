import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'

/** 读取固定成品文件，拒绝链接和过大的输出。
 * @param directory 本次任务的工作目录。
 */
export async function readAssistantDraft(directory) {
  const path = join(directory, 'tool.json')
  const entry = await lstat(path).catch((error) => {
    if (error.code === 'ENOENT') {
      throw new Error('Codex 未交付 tool.json，请重试创建工具')
    }

    throw error
  })
  const limit = 128 * 1024

  if (!entry.isFile() || entry.nlink !== 1 || entry.size > limit) {
    throw new Error('Codex 交付的 tool.json 文件类型或大小无效')
  }
  const file = await open(path, 'r')

  try {
    const opened = await file.stat()

    if (
      opened.dev !== entry.dev ||
      opened.ino !== entry.ino ||
      opened.nlink !== 1
    ) {
      throw new Error('Codex 的成品文件已变化，请重试')
    }
    const buffer = Buffer.alloc(limit + 1)
    const { bytesRead } = await file.read(buffer)

    if (bytesRead > limit) {
      throw new Error('Codex 交付的 tool.json 超过大小限制')
    }

    return buffer.toString('utf8', 0, bytesRead)
  } finally {
    await file.close()
  }
}
