import {
  cpSync,
  existsSync,
  mkdirSync,
  lstatSync,
  readdirSync,
  readFileSync,
} from 'node:fs'
import { join } from 'node:path'

/** 按共用清单检查交付所需的入口和脚本，缺失时阻止生成安装包。
 * @param directory 本次导出的交付目录。
 */
export function verifyDelivery(directory) {
  const required = JSON.parse(
    readFileSync(new URL('./delivery-files.json', import.meta.url), 'utf8'),
  )
  const missing = required.filter((name) => {
    const path = join(directory, name)

    return !existsSync(path) || !lstatSync(path).isFile()
  })

  if (missing.length) {
    throw new Error('交付文件缺失，已停止打包：\n' + missing.join('\n'))
  }

  return { requiredFiles: required.length }
}

/** 将选定 Node 与 npm 放入交付目录，排除全局 CLI 和个人 npm 配置。
 * @param destination 尚不存在的运行环境目录。
 * @param runtimeDirectory 本次打包实际使用的 Node 安装目录。
 */
export function bundleNodeRuntime(destination, runtimeDirectory) {
  const executable = join(runtimeDirectory, 'node.exe')
  const npm = join(runtimeDirectory, 'node_modules/npm')

  if (!existsSync(executable) || !existsSync(join(npm, 'bin/npm-cli.js'))) {
    throw new Error('Node/npm 运行环境不完整，未生成交付包')
  }

  if (existsSync(destination)) {
    throw new Error('拒绝覆盖已有包内运行环境')
  }

  mkdirSync(join(destination, 'node_modules'), { recursive: true })

  for (const name of [
    'node.exe',
    'LICENSE',
    'README.md',
    'npm',
    'npm.cmd',
    'npm.ps1',
    'npx',
    'npx.cmd',
    'npx.ps1',
  ]) {
    if (existsSync(join(runtimeDirectory, name))) {
      cpSync(join(runtimeDirectory, name), join(destination, name))
    }
  }

  cpSync(npm, join(destination, 'node_modules/npm'), {
    recursive: true,
    filter: (path) =>
      !lstatSync(path).isSymbolicLink() &&
      !new RegExp(
        '(?:^|[\\\\/])(?:\\.npmrc|\\.cache|_logs)(?:[\\\\/]|$)|\\.(?:log|tmp)$',
        'i',
      ).test(path),
  })
}

/** 统计实际交付文件，用于检查压缩结果完整性。
 * @param directory 交付根目录。
 */
export function deliveryFileCount(directory) {
  return readdirSync(directory, { withFileTypes: true }).reduce(
    (count, item) =>
      count +
      (item.isDirectory() ? deliveryFileCount(join(directory, item.name)) : 1),
    0,
  )
}
