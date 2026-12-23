import { openSync, closeSync, readSync, writeSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  bundledCodexExecutable,
  bundledProxyExecutable,
} from './platform-runtime.mjs'

/** 为 Windows 生成的 ZIP 写入标准 Unix 执行权限，使 Mac 可直接运行 .command 和 Node。
 * @param file 本次生成的普通 ZIP，拒绝 ZIP64 或损坏目录。
 */
export function setDeliveryPermissions(file) {
  const descriptor = openSync(file, 'r+')

  try {
    const size = statSync(file).size
    const tail = Buffer.alloc(Math.min(size, 65557))

    readSync(descriptor, tail, 0, tail.length, size - tail.length)

    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))

    if (end < 0) {
      throw new Error('压缩包目录无效')
    }

    const count = tail.readUInt16LE(end + 10)
    const length = tail.readUInt32LE(end + 12)
    const offset = tail.readUInt32LE(end + 16)

    if (count === 65535 || offset + length > size) {
      throw new Error('不支持该压缩包目录格式')
    }

    const directory = Buffer.alloc(length)

    readSync(descriptor, directory, 0, length, offset)

    let cursor = 0

    for (let index = 0; index < count; index++) {
      if (directory.readUInt32LE(cursor) !== 0x02014b50) {
        throw new Error('压缩包文件目录损坏')
      }

      const nameLength = directory.readUInt16LE(cursor + 28)
      const extraLength = directory.readUInt16LE(cursor + 30)
      const commentLength = directory.readUInt16LE(cursor + 32)
      const name = directory
        .subarray(cursor + 46, cursor + 46 + nameLength)
        .toString('utf8')
      const mode = name.endsWith('/')
        ? 0o40755
        : new RegExp(
              '\\.(?:command|sh)$|\\/node-darwin-(?:arm64|x64)\\/node$|\\/node-linux-(?:arm64|x64)\\/bin\\/node$|\\/runtime\\/grok\\/(?:darwin|linux)-(?:arm64|x64)\\/grok$',
            ).test(name) ||
            bundledCodexExecutable(name.replace(new RegExp('^CodeR\\/'), '')) ||
            bundledProxyExecutable(name.replace(new RegExp('^CodeR\\/'), ''))
          ? 0o100755
          : 0o100644

      directory[cursor + 5] = 3

      directory.writeUInt32LE((mode * 65536) >>> 0, cursor + 38)

      cursor += 46 + nameLength + extraLength + commentLength
    }

    if (cursor !== length) {
      throw new Error('压缩包文件目录长度不一致')
    }

    writeSync(descriptor, directory, 0, length, offset)

    return { files: count }
  } finally {
    closeSync(descriptor)
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  console.log(JSON.stringify(setDeliveryPermissions(process.argv[2])))
}
