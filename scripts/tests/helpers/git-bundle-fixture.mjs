import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 创建旧包残留 Git，用于验证新交付不会携带它。
 * @param workspace 模拟交付目录。
 */
export async function syntheticGitBundle(workspace) {
  const targets = {}

  for (const target of [
    'win32-x64',
    'darwin-x64',
    'darwin-arm64',
    'linux-x64',
    'linux-arm64',
  ]) {
    const root = join(workspace, 'runtime/git', target)

    mkdirSync(root, { recursive: true })

    writeFileSync(join(root, 'git.tar.gz'), 'retired-git-must-not-ship')

    targets[target] = { sha256: 'invalid-retired-git' }
  }

  writeFileSync(
    join(workspace, 'runtime/git/manifest.json'),
    JSON.stringify({ targets }),
  )
}
