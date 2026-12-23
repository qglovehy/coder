import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** 安装器写入程序文件期间暂停自动拉起服务，避免读取不完整文件。
 * @param workspace 当前安装目录。
 */
export function installingApplication(workspace) {
  const file = join(workspace, '.coder-install.lock')

  if (!existsSync(file)) {
    return false
  }

  JSON.parse(readFileSync(file, 'utf8'))

  return true
}
