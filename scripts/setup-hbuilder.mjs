import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const project = fileURLToPath(new URL('../apps/mobile/', import.meta.url))
const modules = join(project, 'node_modules')
const stamp = join(modules, '.coder-hbuilder.sha256')

/** 检查 HBuilderX 项目本地的编译入口和直接依赖，避免误用根工作区的提升依赖。
 * @param manifest 移动端 package.json 内容。
 */
function dependenciesPresent(manifest) {
  const packages = { ...manifest.dependencies, ...manifest.devDependencies }

  return (
    existsSync(join(modules, '@dcloudio/vite-plugin-uni/bin/uni.js')) &&
    Object.keys(packages).every((name) =>
      existsSync(join(modules, name, 'package.json')),
    )
  )
}

/** 复用锁定的本地依赖，根工作区清理或锁文件变化后按需恢复。 */
function setup() {
  const manifestSource = readFileSync(join(project, 'package.json'))
  const manifest = JSON.parse(manifestSource)
  const fingerprint = createHash('sha256')
    .update(manifestSource)
    .update(readFileSync(join(project, 'package-lock.json')))
    .update(process.platform + '/' + process.arch)
    .digest('hex')

  if (
    existsSync(stamp) &&
    readFileSync(stamp, 'utf8') === fingerprint &&
    dependenciesPresent(manifest)
  ) {
    return
  }

  const bin = dirname(process.execPath)
  const npm = [
    process.env.npm_execpath,
    join(bin, 'node_modules/npm/bin/npm-cli.js'),
    join(bin, '../lib/node_modules/npm/bin/npm-cli.js'),
  ].find((path) => path && existsSync(path))

  if (!npm) {
    throw new Error('当前 Node.js 未找到 npm，请检查运行环境。')
  }

  rmSync(stamp, { force: true })

  console.log('正在按锁文件恢复 APP 编译依赖…')
  const result = spawnSync(
    process.execPath,
    [
      npm,
      'ci',
      '--prefix',
      project,
      '--workspaces=false',
      '--include=dev',
      '--prefer-offline',
      '--no-audit',
      '--no-fund',
    ],
    { cwd: project, stdio: 'inherit', windowsHide: true },
  )

  if (result.error) {
    throw result.error
  }

  if (result.status !== 0) {
    throw new Error('npm ci 失败（' + (result.signal || result.status) + '）。')
  }

  if (!dependenciesPresent(manifest)) {
    throw new Error('安装完成后，移动端项目的本地编译依赖仍不完整。')
  }

  writeFileSync(stamp, fingerprint)

  console.log('APP 编译依赖已就绪。')
}

try {
  setup()
} catch (error) {
  console.error('APP 编译依赖准备失败：' + error.message)

  process.exitCode = 1
}
