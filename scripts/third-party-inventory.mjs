import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { projectRoot } from '../config/local.mjs'

const lockfiles = [
  'package-lock.json',
  'apps/mobile/package-lock.json',
  'apps/relay-server/package-lock.json',
  'scripts/embedding-runtime/package-lock.json',
  'scripts/release-dependencies/package-lock.json',
]

/** 从受版本管理的 npm 锁文件列出所有第三方包；不把缺少许可声明当成已获授权。
 * @param root 包含五份 npm 锁文件的项目根目录。
 */
export function thirdPartyInventory(root = projectRoot) {
  const packages = new Map()
  const locks = []

  for (const file of lockfiles) {
    const content = readFileSync(join(root, file), 'utf8').replaceAll(
      '\r\n',
      '\n',
    )
    const lock = JSON.parse(content)

    locks.push({
      file,
      sha256: createHash('sha256').update(content).digest('hex'),
    })

    for (const [path, metadata] of Object.entries(lock.packages || {})) {
      if (!path.includes('node_modules/') || metadata.link) {
        continue
      }
      const name = metadata.name || path.split('node_modules/').at(-1)
      const version = metadata.version || 'UNKNOWN'
      const license = metadata.license || 'UNSPECIFIED'
      const key = JSON.stringify([name, version, license])
      const item = packages.get(key) || {
        name,
        version,
        license,
        locations: [],
      }

      item.locations.push({ lockfile: file, path })

      packages.set(key, item)
    }
  }

  return {
    schema: 1,
    scope:
      'All third-party entries in tracked npm lockfiles, including development and optional platform dependencies. License metadata is not a compliance certification.',
    lockfiles: locks,
    packages: [...packages.values()].sort((left, right) =>
      JSON.stringify([left.name, left.version, left.license]).localeCompare(
        JSON.stringify([right.name, right.version, right.license]),
        'en',
      ),
    ),
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const output = join(projectRoot, 'third-party/npm-inventory.json')
  const content = JSON.stringify(thirdPartyInventory(), null, 2) + '\n'

  if (process.argv.includes('--check')) {
    if (readFileSync(output, 'utf8').replaceAll('\r\n', '\n') !== content) {
      throw new Error('第三方许可清单已过期，请运行 npm run licenses:inventory')
    }
  } else {
    writeFileSync(output, content)
  }
}
