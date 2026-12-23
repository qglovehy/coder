import { createWriteStream, mkdirSync, readdirSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'

/** 将 ZIP 解压到隔离目录，仅接受跨平台有效的普通文件。
 * @param archive 服务端接收的 ZIP 文件。
 * @param directory 本次安装的隔离目录。
 */
export async function extractPlugin(archive, directory) {
  const { default: yauzl } = await import('yauzl')
  const zip = await new Promise((resolve, reject) => {
    yauzl.open(
      archive,
      { lazyEntries: true, strictFileNames: true },
      (error, value) => {
        if (error) {
          reject(
            new Error('无法读取 ZIP 插件包，请检查文件是否完整', {
              cause: error,
            }),
          )
        } else {
          resolve(value)
        }
      },
    )
  })
  const names = new Map()
  let bytes = 0
  let files = 0
  let entries = 0

  mkdirSync(directory, { mode: 0o700 })

  await new Promise((resolve, reject) => {
    /** 终止损坏或不安全归档，保留原始错误。
     * @param error 解压错误。
     */
    function fail(error) {
      zip.close()

      reject(error)
    }

    zip.once('error', fail)

    zip.once('end', resolve)

    zip.on('entry', async (entry) => {
      try {
        const name = entry.fileName.replace(new RegExp('\\/$'), '')
        const parts = name.split('/')
        const type = (entry.externalFileAttributes >>> 16) & 0o170000

        entries++

        if (
          !name ||
          name.length > 1024 ||
          parts.some(
            (part) =>
              !part ||
              part === '.' ||
              part === '..' ||
              new RegExp('[\\\\:<>"|?*]').test(part) ||
              [...part].some((character) => character.charCodeAt(0) < 32) ||
              new RegExp('[ .]$').test(part) ||
              new RegExp(
                '^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\\.|$)',
                'i',
              ).test(part),
          ) ||
          entry.isEncrypted() ||
          (type && ![0o100000, 0o040000].includes(type)) ||
          entries > 4000
        ) {
          throw new Error('插件包含不支持的文件或路径')
        }

        if (
          parts[0] === '__MACOSX' ||
          parts.at(-1) === '.DS_Store' ||
          parts.at(-1).startsWith('._')
        ) {
          zip.readEntry()

          return
        }

        for (let index = 1; index <= parts.length; index++) {
          const path = parts.slice(0, index).join('/')
          const key = path.toLowerCase()
          const previous = names.get(key)

          if (previous && previous !== path) {
            throw new Error('插件包存在大小写冲突的路径')
          }

          names.set(key, path)
        }

        if (entry.fileName.endsWith('/')) {
          mkdirSync(join(directory, name), { recursive: true, mode: 0o700 })

          zip.readEntry()

          return
        }

        bytes += entry.uncompressedSize

        files++

        if (bytes > 20 * 1024 * 1024 || files > 2000) {
          throw new Error('插件包超过 20 MB 或 2000 个文件')
        }
        const path = join(directory, name)

        mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
        const stream = await new Promise((ready, failed) => {
          zip.openReadStream(entry, (error, value) =>
            error ? failed(error) : ready(value),
          )
        })

        await pipeline(
          stream,
          createWriteStream(path, {
            flags: 'wx',
            mode: (entry.externalFileAttributes >>> 16) & 0o111 ? 0o700 : 0o600,
          }),
        )

        zip.readEntry()
      } catch (error) {
        fail(error)
      }
    })

    zip.readEntry()
  })

  if (existsSync(join(directory, 'plugin.json'))) {
    return directory
  }
  const children = readdirSync(directory, { withFileTypes: true })

  if (
    children.length === 1 &&
    children[0].isDirectory() &&
    existsSync(join(directory, children[0].name, 'plugin.json'))
  ) {
    return join(directory, children[0].name)
  }

  throw new Error('请选择包含 plugin.json 的 ZIP 插件包')
}
