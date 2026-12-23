import { randomUUID } from 'node:crypto'
import { writeFileSync, renameSync, rmSync } from 'node:fs'

/** 先写入同目录下的私有临时文件，再原子替换。失败时清除本次临时文件。
 * @param path 已验证的目标路径，调用方负责创建目录。
 * @param value 完整的待保存记录。
 * @param flush 是否在替换前要求系统将写入刷到磁盘。
 */
export function writePrivateJson(path: string, value: unknown, flush = false) {
  const temporary = path + '.' + randomUUID() + '.tmp'

  try {
    writeFileSync(temporary, JSON.stringify(value), {
      mode: 0o600,
      flag: 'wx',
      flush,
    })

    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}
