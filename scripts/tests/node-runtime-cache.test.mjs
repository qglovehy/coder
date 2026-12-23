import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { cachedNodeArchive } from '../node-runtime-cache.mjs'
import { distributablePath, exportSource } from '../export-source.mjs'
import { projectRoot } from '../../config/local.mjs'

const version = 'v24.16.0'
const name = 'node-' + version + '-darwin-arm64.tar.gz'
const bytes = Buffer.from('isolated-runtime-archive')
const checksum = createHash('sha256').update(bytes).digest('hex')
const manifest = checksum + '  ' + name + '\n'

/** 创建不接触真实运行环境或网络的缓存测试目录。
 * @param context 测试清理生命周期。
 */
function fixture(context) {
  const root = mkdtempSync(join(tmpdir(), 'coder-cache-test-'))
  const cacheDirectory = join(root, '.cache/node-packages')
  const legacyDirectory = join(root, 'legacy')

  context.after(() => {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

    rmSync(root, { recursive: true, force: true })
  })

  return { root, cacheDirectory, legacyDirectory, log: () => {} }
}

test('首次缓存运行包及校验清单，第二次离线复用；损坏时仅重新下载运行包', async (context) => {
  const options = fixture(context)
  const requests = []
  const download = async (url) => {
    requests.push(url)

    return new Response(url.endsWith('SHASUMS256.txt') ? manifest : bytes)
  }
  const file = await cachedNodeArchive(version, name, {
    ...options,
    fetch: download,
  })

  assert.equal(file, join(options.cacheDirectory, version, name))

  assert.deepEqual(readFileSync(file), bytes)

  assert.equal(requests.length, 2)

  assert.equal(
    await cachedNodeArchive(version, name, {
      ...options,
      fetch: () => assert.fail('完整缓存不应联网'),
    }),
    file,
  )

  writeFileSync(file, 'partial-download')

  await cachedNodeArchive(version, name, { ...options, fetch: download })

  assert.equal(requests.length, 3)

  assert.ok(requests.at(-1).endsWith(name))

  assert.deepEqual(readFileSync(file), bytes)

  assert.deepEqual(
    readdirSync(join(options.cacheDirectory, version)).sort(),
    ['SHASUMS256.txt', name].sort(),
  )
})

test('有效旧缓存复制到项目，不重复下载且不删除旧文件', async (context) => {
  const options = fixture(context)

  mkdirSync(options.legacyDirectory)

  writeFileSync(join(options.legacyDirectory, name), bytes)
  const requests = []
  const file = await cachedNodeArchive(version, name, {
    ...options,
    fetch: async (url) => {
      requests.push(url)

      assert.ok(url.endsWith('SHASUMS256.txt'))

      return new Response(manifest)
    },
  })

  assert.equal(requests.length, 1)

  assert.deepEqual(readFileSync(file), bytes)

  assert.deepEqual(readFileSync(join(options.legacyDirectory, name)), bytes)
})

test('打包离线模式遇到缺失、损坏的运行包或清单均不联网，完整缓存直接复用', async (context) => {
  const options = {
    ...fixture(context),
    offline: true,
    fetch: () => assert.fail('打包时禁止下载'),
  }

  await assert.rejects(
    cachedNodeArchive(version, name, options),
    new RegExp('setup:pack'),
  )

  writeFileSync(
    join(options.cacheDirectory, version, 'SHASUMS256.txt'),
    manifest,
  )

  await assert.rejects(
    cachedNodeArchive(version, name, options),
    new RegExp('缺失或校验失败'),
  )

  const file = join(options.cacheDirectory, version, name)

  writeFileSync(file, 'partial')

  await assert.rejects(
    cachedNodeArchive(version, name, options),
    new RegExp('缺失或校验失败'),
  )

  writeFileSync(file, bytes)

  assert.equal(await cachedNodeArchive(version, name, options), file)
})

test('流式下载报告开始和完成，连续无数据超时会取消并清理半成品', async (context) => {
  const options = fixture(context)
  const messages = []

  await cachedNodeArchive(version, name, {
    ...options,
    log: (message) => messages.push(message),
    fetch: async (url) =>
      new Response(url.endsWith('SHASUMS256.txt') ? manifest : bytes, {
        headers: { 'content-length': String(bytes.length) },
      }),
  })

  assert.ok(messages.some((message) => message.startsWith('开始下载')))

  assert.ok(messages.some((message) => message.includes('通过 SHA256 校验')))

  rmSync(join(options.cacheDirectory, version, name))
  let canceled = false

  await assert.rejects(
    cachedNodeArchive(version, name, {
      ...options,
      idleTimeoutMs: 50,
      fetch: async () =>
        new Response(
          new ReadableStream({
            /** 发送少量数据后模拟服务器不再响应。
             * @param controller 测试响应流控制器。
             */
            start(controller) {
              controller.enqueue(new Uint8Array([1, 2, 3]))
            },
            /** 记录超时是否确实中断响应流。 */
            cancel() {
              canceled = true
            },
          }),
        ),
    }),
    new RegExp('未收到数据'),
  )

  assert.equal(canceled, true)

  assert.deepEqual(readdirSync(join(options.cacheDirectory, version)), [
    'SHASUMS256.txt',
  ])
})

test('缓存区分版本和平台，Windows 与 Mac 两种架构共用每个版本的校验清单', async (context) => {
  const options = fixture(context)
  const requests = []

  for (const release of [version, 'v24.17.0']) {
    const names = [
      'darwin-arm64.tar.gz',
      'darwin-x64.tar.gz',
      'linux-x64.tar.gz',
      'linux-arm64.tar.gz',
      'win-x64.zip',
    ].map((suffix) => 'node-' + release + '-' + suffix)
    const fetch = async (url) => {
      requests.push(url)

      return new Response(
        url.endsWith('SHASUMS256.txt')
          ? names.map((archive) => checksum + '  ' + archive).join('\n')
          : bytes,
      )
    }

    for (const archive of names) {
      const file = await cachedNodeArchive(release, archive, {
        ...options,
        fetch,
      })

      assert.equal(file, join(options.cacheDirectory, release, archive))

      assert.deepEqual(readFileSync(file), bytes)
    }
  }

  assert.equal(requests.length, 12)

  assert.equal(
    requests.filter((url) => url.endsWith('SHASUMS256.txt')).length,
    2,
  )
})

test('错误下载和异常清单不进入缓存，重试可恢复且无临时文件残留', async (context) => {
  const options = fixture(context)

  await assert.rejects(
    cachedNodeArchive(version, name, {
      ...options,
      fetch: async (url) =>
        new Response(url.endsWith('SHASUMS256.txt') ? manifest : 'corrupted'),
    }),
    new RegExp('校验失败'),
  )

  assert.deepEqual(readdirSync(join(options.cacheDirectory, version)), [
    'SHASUMS256.txt',
  ])

  await assert.rejects(
    cachedNodeArchive(version, name, {
      ...options,
      fetch: async () => new Response('', { status: 503 }),
    }),
    new RegExp('下载失败'),
  )

  writeFileSync(
    join(options.cacheDirectory, version, 'SHASUMS256.txt'),
    'invalid manifest',
  )

  await assert.rejects(
    cachedNodeArchive(version, name, {
      ...options,
      fetch: async () => new Response('invalid manifest'),
    }),
    new RegExp('SHA256'),
  )

  const file = await cachedNodeArchive(version, name, {
    ...options,
    fetch: async (url) =>
      new Response(url.endsWith('SHASUMS256.txt') ? manifest : bytes),
  })

  assert.deepEqual(readFileSync(file), bytes)

  for (const [release, archive] of [
    ['../outside', name],
    [version, '../outside.zip'],
  ]) {
    await assert.rejects(
      cachedNodeArchive(release, archive, options),
      new RegExp('无效'),
    )
  }
})

test('项目缓存被 Git 忽略，源码目录没有 Git 元数据时也不导出缓存', (context) => {
  const options = fixture(context)

  assert.equal(
    distributablePath('.cache/node-packages/v24.16.0/SHASUMS256.txt'),
    false,
  )

  assert.match(
    execFileSync(
      'git',
      [
        'check-ignore',
        '--no-index',
        '.cache/node-packages/v24.16.0/SHASUMS256.txt',
      ],
      { cwd: projectRoot, encoding: 'utf8' },
    ),
    new RegExp('\\.cache'),
  )
  const workspace = join(options.root, 'workspace')

  mkdirSync(join(workspace, '.cache/node-packages'), { recursive: true })

  writeFileSync(join(workspace, 'package.json'), '{}')

  writeFileSync(
    join(workspace, '.cache/node-packages/SHASUMS256.txt'),
    'local-cache',
  )
  const destination = join(options.root, 'exported')
  const result = exportSource(
    destination,
    workspace,
    join(options.root, 'private'),
  )

  assert.equal(result.files, 1)

  assert.deepEqual(readdirSync(destination), ['package.json'])

  assert.equal(
    existsSync(new URL('../pack-source.ps1', import.meta.url)),
    false,
  )

  assert.match(
    readFileSync(new URL('../pack-release.mjs', import.meta.url), 'utf8'),
    new RegExp('const cache = options.cachedArchive \\|\\| cachedNodeArchive'),
  )

  assert.match(
    readFileSync(new URL('../pack-release.mjs', import.meta.url), 'utf8'),
    new RegExp('offline: true'),
  )
})
