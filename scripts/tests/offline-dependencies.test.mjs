import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { digest } from '../package-files.mjs'
import { platformDependencyDirectory } from '../platform-runtime.mjs'
import {
  bundledDependencyArchive,
  unpackBundledDependencies,
} from '../mac-offline-dependencies.mjs'

test('依赖归档匹配架构和锁文件，校验失败保留旧依赖，恢复后重建共享协议链接', async (context) => {
  const workspace = mkdtempSync(join(tmpdir(), 'coder-test-offline-'))
  const platform = process.platform + '-' + process.arch
  const directory = platformDependencyDirectory(workspace, platform)
  const archive = join(directory, 'dependencies.tar.gz')
  const staging = join(workspace, 'fixture')
  const lock = '{"lockfileVersion":3}'
  const executable =
    process.platform === 'win32' ? 'esbuild.exe' : 'bin/esbuild'

  context.after(() => rmSync(workspace, { recursive: true, force: true }))

  /** 写入隔离安装所需文件。
   * @param name 相对于本次临时目录的文件名。
   * @param content 测试文件内容。
   */
  function put(name, content) {
    const file = join(workspace, name)

    mkdirSync(dirname(file), { recursive: true })

    writeFileSync(file, content)
  }

  put('package-lock.json', lock)

  put('packages/protocol/package.json', '{"name":"@coder/protocol"}')

  put('fixture/node_modules/tsx/dist/loader.mjs', 'export {}')

  put('fixture/node_modules/@esbuild/' + platform + '/' + executable, 'fixture')

  put('node_modules/previous.txt', 'previous')

  mkdirSync(directory, { recursive: true })

  execFileSync('tar', ['-czf', archive, '-C', staging, 'node_modules'])
  const bytes = readFileSync(archive)

  writeFileSync(
    join(directory, 'dependencies.sha256'),
    digest(lock) + ' ' + digest(bytes),
  )

  writeFileSync(archive, 'corrupted')

  assert.throws(
    () => bundledDependencyArchive(workspace),
    new RegExp('校验失败'),
  )

  assert.equal(
    readFileSync(join(workspace, 'node_modules/previous.txt'), 'utf8'),
    'previous',
  )

  writeFileSync(archive, bytes)

  writeFileSync(join(workspace, 'package-lock.json'), '{}')

  assert.equal(bundledDependencyArchive(workspace), undefined)

  writeFileSync(join(workspace, 'package-lock.json'), lock)

  assert.equal(bundledDependencyArchive(workspace), archive)

  await unpackBundledDependencies(workspace, archive)

  assert.equal(
    JSON.parse(
      readFileSync(
        join(workspace, 'node_modules/@coder/protocol/package.json'),
        'utf8',
      ),
    ).name,
    '@coder/protocol',
  )

  assert.throws(
    () => readFileSync(join(workspace, 'node_modules/previous.txt')),
    { code: 'ENOENT' },
  )
})
