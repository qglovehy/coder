import {
  mkdirSync,
  writeFileSync,
  renameSync,
  rmSync,
  readFileSync,
  existsSync,
} from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

/** 原子保存独立插件数据，不覆盖损坏文件或吞掉磁盘异常。
 * @param path 目标文件。
 * @param value JSON 数据。
 */
export function saveJson(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = path + '.' + randomUUID() + '.tmp'

  try {
    writeFileSync(temporary, JSON.stringify(value), {
      encoding: 'utf8',
      mode: 0o600,
    })

    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}

/** 缺失时返回初始值，损坏时保留原件并报错。
 * @param path 私有数据文件。
 * @param fallback 首次使用的初始值。
 */
export function readJson(path, fallback) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback
}
