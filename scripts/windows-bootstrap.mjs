import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import {
  lstat,
  mkdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import archiver from 'archiver'
import { inventoryFiles } from './package-files.mjs'
import { findProgram } from './first-start-config.mjs'

const execute = promisify(execFile)
const npmFlags = ['--no-audit', '--no-fund', '--no-bin-links']

/** 为 Windows 安装器准备已安装的运行依赖和 CLI。
 * @param payload 安装器独占的交付目录。
 * @param options 固定 Codex 版本、进度回调及可替换的命令执行边界。
 */
export async function bundleWindowsBootstrap(payload, options = {}) {
  const runtime = join(payload, 'runtime/node')
  const node = join(runtime, 'node.exe')
  const npm = join(runtime, 'node_modules/npm/bin/npm-cli.js')
  const run = options.execute || execute
  const progress = options.onProgress || console.log
  const settings = {
    cwd: payload,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
    timeout: 15 * 60 * 1000,
  }
  const lock = await readFile(join(payload, 'package-lock.json'))
  const modules = join(payload, 'node_modules')
  const cliDirectory = join(payload, 'runtime/windows-clis')

  progress('准备 Windows EXE 运行依赖…')

  await mkdir(cliDirectory, { recursive: true })

  await run(node, [npm, 'ci', '--omit=dev', ...npmFlags], settings)

  // 安装时重建本地协议链接，使协议文件继续从程序目录加载。
  const protocol = join(modules, '@coder/protocol')

  if (!(await lstat(protocol)).isSymbolicLink()) {
    throw new Error('Windows 运行依赖的共享协议必须链接到程序目录')
  }

  await unlink(protocol)

  const registry = 'https://registry.npmjs.org'

  let codexVersion = options.codexVersion

  if (codexVersion === undefined) {
    progress('查询 Codex CLI 最新稳定版…')

    const latest = await run(
      node,
      [
        npm,
        'view',
        '@openai/codex@latest',
        'version',
        '--json',
        '--prefer-online',
        '--registry=' + registry,
        '--@openai:registry=' + registry,
      ],
      settings,
    )

    codexVersion = JSON.parse(latest.stdout)
  }

  if (
    typeof codexVersion !== 'string' ||
    !new RegExp('^\\d+\\.\\d+\\.\\d+$').test(codexVersion)
  ) {
    throw new Error('无法确认 Codex CLI 版本，未生成安装包')
  }

  progress('下载并安装 Codex CLI ' + codexVersion + '，准备内置 Windows EXE…')

  await run(
    node,
    [
      npm,
      'install',
      '--prefix',
      cliDirectory,
      '--include=optional',
      ...npmFlags,
      '--@openai:registry=' + registry,
      '@openai/codex@' + codexVersion,
    ],
    settings,
  )

  const cliModules = join(cliDirectory, 'node_modules')
  const codex = findProgram(join(cliModules, '@openai'), 'codex.exe')

  progress('校验包内 Codex CLI ' + codexVersion + '…')

  const verifiedCodex = await run(codex, ['--version'], settings)

  if (verifiedCodex.stdout.trim() !== 'codex-cli ' + codexVersion) {
    throw new Error('包内 Codex CLI 与目标版本不一致，未生成安装包')
  }

  const { stdout } = await run(
    node,
    [
      '-p',
      'process.platform + "/" + process.arch + "/" + process.versions.node',
    ],
    settings,
  )
  const file = join(payload, 'runtime/windows-dependencies.zip')
  const prepared = join(dirname(payload), 'prepared-node-modules')

  await rename(modules, prepared)

  const files = inventoryFiles(prepared)
  const archive = archiver('zip', { zlib: { level: 0 } })
  const output = createWriteStream(file, { flags: 'wx' })
  const sha256 = createHash('sha256')

  await new Promise((ready, reject) => {
    output.once('close', ready)

    output.once('error', reject)

    archive.once('error', reject)

    archive.on('warning', reject)

    archive.on('data', (chunk) => sha256.update(chunk))

    archive.pipe(output)

    for (const name of files) {
      archive.file(join(prepared, name), { name })
    }

    void archive.finalize().catch(reject)
  })

  await writeFile(
    join(payload, 'runtime/windows-bootstrap.json'),
    JSON.stringify({
      lockSha256: createHash('sha256').update(lock).digest('hex'),
      runtime: stdout.trim(),
      archiveSha256: sha256.digest('hex'),
      codexVersion,
    }) + '\n',
  )

  progress('已内置 Codex CLI ' + codexVersion + '，EXE 安装时无需下载 CLI')
}
