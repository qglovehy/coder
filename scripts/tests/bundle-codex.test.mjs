import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { bundleCodex } from '../bundle-codex.mjs'

const tar =
  process.platform === 'win32'
    ? join(process.env.SystemRoot, 'System32/tar.exe')
    : '/usr/bin/tar'

test('内置跨平台 Codex 使用固定版本平台包，保留辅助文件和二进制路径', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-bundle-codex-'))

  context.after(() => rmSync(root, { recursive: true, force: true }))
  const destination = join(root, 'output')
  const targets = ['linux-x64', 'win32-x64', 'darwin-arm64']
  const packed = []
  const requests = []

  const options = {
    cacheDirectory: join(root, 'cache'),
    version: '0.177.1',
    /** 返回指定版本的官方声明测试样本。
     * @param url 官方声明地址。
     */
    async request(url) {
      requests.push(url)

      if (url.endsWith('/NOTICE')) {
        return { ok: false, status: 503 }
      }

      return {
        ok: true,
        text: async () => 'upstream-' + new URL(url).pathname.split('/').at(-1),
      }
    },
    /** 模拟执行 Codex 安装命令。
     * @param command 待执行的程序。
     * @param args 传给程序的命令行选项。
     */
    async execute(command, args) {
      if (command === tar) {
        execFileSync(command, args)

        return
      }

      assert.equal(command, process.execPath)

      assert.equal(args[1], 'pack')

      assert.ok(args.includes('--ignore-scripts'))
      const target = targets[packed.length]
      const version = '0.177.1-' + target

      assert.equal(args[2], '@openai/codex@' + version)

      packed.push(target)

      const staging = args[args.indexOf('--pack-destination') + 1]
      const vendor = join(staging, 'fixture/package/vendor', target)

      mkdirSync(join(vendor, 'bin'), { recursive: true })
      const name = target.startsWith('win32-') ? 'codex.exe' : 'codex'

      writeFileSync(join(vendor, 'bin', name), target)

      writeFileSync(join(vendor, 'helper'), 'helper')

      writeFileSync(join(vendor, 'NOTICE'), 'vendor-notice')

      writeFileSync(
        join(staging, 'fixture/package/vendor/ThirdPartyNotices.txt'),
        'vendor-root-notice',
      )

      writeFileSync(join(staging, 'fixture/package/LICENSE'), 'package-license')

      writeFileSync(
        join(staging, 'fixture/package/NOTICE.md'),
        'package-notice',
      )

      mkdirSync(join(staging, 'fixture/package/licenses'))

      writeFileSync(
        join(staging, 'fixture/package/licenses/dependency.txt'),
        'dependency-license',
      )

      writeFileSync(join(staging, 'fixture/package/README.md'), 'not-a-license')

      execFileSync(tar, [
        '-czf',
        join(staging, 'openai-codex-' + version + '.tgz'),
        '-C',
        join(staging, 'fixture'),
        'package',
      ])
    },
  }
  const result = await bundleCodex(destination, targets, options)

  assert.deepEqual(packed, targets)

  assert.deepEqual(result.binaries, {
    'linux-x64': 'runtime/codex-linux-x64/bin/codex',
    'win32-x64': 'runtime/codex-win32-x64/bin/codex.exe',
    'darwin-arm64': 'runtime/codex-darwin-arm64/bin/codex',
  })

  for (const target of targets) {
    const legal = join(destination, 'third-party/codex', target)

    assert.equal(
      readFileSync(join(legal, 'LICENSE'), 'utf8'),
      'upstream-LICENSE',
    )

    assert.equal(readFileSync(join(legal, 'NOTICE'), 'utf8'), 'upstream-NOTICE')

    assert.equal(
      readFileSync(join(legal, 'package/LICENSE'), 'utf8'),
      'package-license',
    )

    assert.equal(
      readFileSync(join(legal, 'package/NOTICE.md'), 'utf8'),
      'package-notice',
    )

    assert.equal(
      readFileSync(join(legal, 'package/vendor/ThirdPartyNotices.txt'), 'utf8'),
      'vendor-root-notice',
    )

    assert.equal(
      readFileSync(join(legal, 'package/licenses/dependency.txt'), 'utf8'),
      'dependency-license',
    )

    assert.ok(!readdirSync(join(legal, 'package')).includes('README.md'))

    const sources = JSON.parse(readFileSync(join(legal, 'SOURCE.json'), 'utf8'))

    assert.equal(sources.package, '@openai/codex@0.177.1-' + target)

    assert.equal(
      sources.notice,
      'https://api.github.com/repos/openai/codex/contents/NOTICE?ref=rust-v0.177.1',
    )

    assert.equal(
      readFileSync(
        join(destination, 'runtime/codex-' + target, 'NOTICE'),
        'utf8',
      ),
      'vendor-notice',
    )

    assert.equal(
      readFileSync(join(destination, result.binaries[target]), 'utf8'),
      target,
    )

    assert.equal(
      readFileSync(
        join(destination, 'runtime', 'codex-' + target, 'helper'),
        'utf8',
      ),
      'helper',
    )
  }

  assert.deepEqual(requests, [
    'https://raw.githubusercontent.com/openai/codex/rust-v0.177.1/LICENSE',
    'https://raw.githubusercontent.com/openai/codex/rust-v0.177.1/NOTICE',
    'https://api.github.com/repos/openai/codex/contents/NOTICE?ref=rust-v0.177.1',
  ])

  assert.deepEqual(
    JSON.parse(readFileSync(join(destination, 'runtime/codex.json'), 'utf8')),
    result,
  )

  assert.ok(
    readdirSync(join(destination, 'runtime')).every(
      (name) => !name.includes('.npm-'),
    ),
  )

  const offline = join(root, 'offline')
  const cached = await bundleCodex(offline, targets, {
    ...options,
    execute: () => assert.fail('复用缓存时不应调用 npm 或 tar'),
    request: () => assert.fail('复用缓存时不应下载许可证'),
  })

  assert.deepEqual(cached, result)

  for (const target of targets) {
    assert.equal(
      readFileSync(join(offline, cached.binaries[target]), 'utf8'),
      target,
    )

    assert.equal(
      readFileSync(
        join(offline, 'third-party/codex', target, 'NOTICE'),
        'utf8',
      ),
      'upstream-NOTICE',
    )
  }

  const target = targets[0]
  const cachedNotice = join(
    root,
    'cache',
    options.version + '-' + target,
    'third-party/codex',
    target,
    'NOTICE',
  )

  writeFileSync(cachedNotice, 'damaged')

  packed.length = 0

  await bundleCodex(join(root, 'repaired'), [target], options)

  assert.deepEqual(packed, [target])

  assert.equal(readFileSync(cachedNotice, 'utf8'), 'upstream-NOTICE')
})

for (const failure of ['http', 'empty', 'network']) {
  test('官方 Codex 声明无法取得时停止打包：' + failure, async (context) => {
    const root = mkdtempSync(join(tmpdir(), 'coder-bundle-codex-'))

    context.after(() => rmSync(root, { recursive: true, force: true }))

    await assert.rejects(
      bundleCodex(root, ['linux-x64'], {
        cacheDirectory: join(root, 'cache'),
        version: '0.177.1',
        /** 模拟官方声明下载失败。
         * @param url 声明地址。
         */
        async request(url) {
          if (url.endsWith('/LICENSE')) {
            return { ok: true, text: async () => 'license' }
          }

          if (failure === 'network') {
            throw new Error('network unavailable')
          }

          return { ok: failure !== 'http', text: async () => '' }
        },
        /** 创建供真实 tar 解压的隔离测试包。
         * @param command 本次执行程序。
         * @param args 程序参数。
         */
        async execute(command, args) {
          if (command === tar) {
            execFileSync(command, args)

            return
          }
          const staging = args[args.indexOf('--pack-destination') + 1]
          const vendor = join(staging, 'fixture/package/vendor/linux-x64/bin')

          mkdirSync(vendor, { recursive: true })

          writeFileSync(join(vendor, 'codex'), 'binary')

          execFileSync(tar, [
            '-czf',
            join(staging, 'openai-codex-0.177.1-linux-x64.tgz'),
            '-C',
            join(staging, 'fixture'),
            'package',
          ])
        },
      }),
      { message: '内置目标平台 Codex 失败：0.177.1-linux-x64' },
    )

    assert.deepEqual(readdirSync(join(root, 'runtime')), [])

    assert.ok(!readdirSync(join(root, 'runtime')).includes('codex.json'))
  })
}

test('目标包下载失败时保留平台与版本信息并清理临时目录', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-bundle-codex-'))

  context.after(() => rmSync(root, { recursive: true, force: true }))
  const cause = new Error('registry unavailable')

  await assert.rejects(
    bundleCodex(root, ['linux-x64'], {
      cacheDirectory: join(root, 'cache'),
      version: '0.177.1',
      /** 模拟执行 Codex 安装命令。 */
      async execute() {
        throw cause
      },
    }),
    { message: '内置目标平台 Codex 失败：0.177.1-linux-x64', cause },
  )

  assert.deepEqual(readdirSync(join(root, 'runtime')), [])
})
