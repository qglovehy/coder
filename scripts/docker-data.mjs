import { randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 创建容器数据卷所需的运行目录。
 * @param directory 容器的私有数据目录。
 */
export function initializeDockerData(directory) {
  for (const name of ['logs', 'cli', 'agent']) {
    mkdirSync(join(directory, name), { recursive: true, mode: 0o700 })
  }
}

/** 原子写入容器私有 JSON。
 * @param file 固定受控路径。
 * @param value 可序列化配置。
 */
export function writeDockerJson(file, value) {
  const temporary = file + '.' + randomUUID() + '.next'

  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
  })

  renameSync(temporary, file)
}
