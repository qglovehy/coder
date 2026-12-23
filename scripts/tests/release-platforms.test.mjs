import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import yauzl from 'yauzl'
import { syntheticGitBundle } from './helpers/git-bundle-fixture.mjs'
import {
  addReleaseRuntimes,
  packPreparedRelease as packRelease,
  stageReleasePlatform,
} from '../pack-release.mjs'
import { cachedNodeArchive } from '../node-runtime-cache.mjs'
import { checkDockerLinuxEngine } from '../pack-docker.mjs'
import { packLinux } from '../pack-linux.mjs'
import { copyWindowsInstallerPayload } from '../pack-windows-installer.mjs'

const systems = {
  windows: ['win32-x64'],
  macos: ['darwin-arm64'],
  'macos-intel': ['darwin-x64'],
  linux: ['linux-x64'],
  'linux-arm64': ['linux-arm64'],
}

/** 替换网络下载和 Docker 引擎，仍真实执行目录隔离、ZIP、清单与发布记录。
 * @param source 测试用已编译目录。
 * @param output 本次测试输出位置。
 * @param options 当前测试的交付参数。
 */
function packPreparedRelease(source, output, options = {}) {
  return packRelease(source, output, {
    ...options,
    bundleDependencies: async (destination, target) => {
      const runtime = join(
        destination,
        target === 'win32-x64' ? 'runtime/node' : 'runtime/node-' + target,
      )

      writeFileSync(join(runtime, 'dependencies.tar.gz'), 'synthetic-' + target)

      writeFileSync(join(runtime, 'dependencies.sha256'), 'synthetic-lock')
    },
    bundleCodex: async (destination, targets, { version } = {}) => {
      mkdirSync(join(destination, 'runtime'), { recursive: true })

      for (const target of targets.filter(
        (value) => !value.startsWith('win32'),
      )) {
        for (const name of [
          'bin/codex',
          'bin/codex-code-mode-host',
          'codex-path/rg',
          'codex-resources/voice/bin/codex-voice-host',
        ]) {
          const file = join(destination, 'runtime/codex-' + target, name)

          mkdirSync(dirname(file), { recursive: true })

          writeFileSync(file, 'synthetic-executable')
        }
      }

      writeFileSync(
        join(destination, 'runtime/codex.json'),
        JSON.stringify({ version: version || '1.2.3', targets }),
      )
    },
    packDocker: async (destination, _output, dockerOptions) => {
      const [architecture] = dockerOptions.architectures
      const target = architecture === 'amd64' ? 'linux-x64' : 'linux-arm64'

      assert.deepEqual(dockerOptions.architectures, [architecture])

      assert.equal(
        existsSync(join(destination, 'runtime/node-linux-x64')),
        false,
      )

      assert.deepEqual(
        JSON.parse(
          readFileSync(join(destination, 'runtime/codex.json'), 'utf8'),
        ).targets,
        [target],
      )
      const file = join(output, 'synthetic-docker-' + architecture + '.tar.gz')

      assert.equal(existsSync(join(destination, 'update-manifest.json')), false)

      assert.equal(existsSync(join(destination, 'scripts/update.mjs')), false)

      assert.equal(
        existsSync(join(destination, 'runtime/codex-' + target + '/bin/codex')),
        true,
      )

      writeFileSync(file, 'synthetic-offline-image')

      return { file, images: [{ file, platform: 'linux/' + architecture }] }
    },
  })
}

/** 创建带明确模拟程序标记的跨平台目录，隔离发布状态和网络。
 * @param context 当前测试生命周期。
 */
async function fixture(context) {
  const root = mkdtempSync(join(tmpdir(), 'coder-release-platforms-'))
  const source = join(root, 'prepared/CodeR')

  context.after(() => rmSync(root, { recursive: true, force: true }))

  for (const name of [
    'web/index.html',
    'Start-CodeR.cmd',
    'Start-CodeR.command',
    'Start-CodeR.sh',
    'scripts/desktop-pet/xiaoma.zip',
    'scripts/windows-desktop/CodeR.Desktop.bin',
    'runtime/grok/win32-x64/grok.exe',
    'runtime/claude/win32-x64/claude.exe',
    'runtime/node/node.exe',
    'runtime/node/node_modules/npm/bin/npm-cli.js',
    'runtime/node-darwin-x64/node',
    'runtime/node-darwin-x64/node_modules/npm/bin/npm-cli.js',
    'runtime/node-darwin-arm64/node',
    'runtime/node-darwin-arm64/node_modules/npm/bin/npm-cli.js',
    'runtime/mihomo/win32-x64/mihomo.exe',
    'runtime/mihomo/darwin-arm64/mihomo',
    'runtime/mihomo/darwin-x64/mihomo',
    'runtime/macos-bootstrap/arm64/dependencies.zip',
    'runtime/macos-bootstrap/x64/clis/node_modules/.package-lock.json',
    'runtime/node-linux-x64/bin/node',
    'runtime/node-linux-x64/lib/node_modules/npm/bin/npm-cli.js',
    'runtime/node-linux-arm64/bin/node',
    'runtime/node-linux-arm64/lib/node_modules/npm/bin/npm-cli.js',
  ]) {
    mkdirSync(dirname(join(source, name)), { recursive: true })

    writeFileSync(join(source, name), 'synthetic-platform-fixture')
  }

  writeFileSync(
    join(source, 'scripts/delivery-files.json'),
    JSON.stringify([
      'package.json',
      'release.json',
      'web/index.html',
      'scripts/windows-desktop/CodeR.Desktop.bin',
    ]),
  )

  writeFileSync(
    join(source, 'package.json'),
    '{"name":"coder-release","type":"module"}',
  )

  writeFileSync(
    join(source, 'release.json'),
    JSON.stringify({
      product: 'CodeR',
      platforms: Object.values(systems).flat(),
      macOffline: true,
    }),
  )

  await syntheticGitBundle(source, join(root, 'git-cache'))

  return { root, source, output: join(root, 'desktop') }
}

/** 读取真实测试 ZIP 的内容和执行权限，避免只验证打包路径字符串。
 * @param file 本轮生成的小型模拟安装包。
 */
async function zipContents(file) {
  const zip = await new Promise((ready, reject) =>
    yauzl.open(file, { lazyEntries: true }, (error, value) =>
      error ? reject(error) : ready(value),
    ),
  )
  const entries = new Map()

  await new Promise((ready, reject) => {
    zip.on('error', reject)

    zip.on('end', ready)

    zip.on('entry', async (entry) => {
      try {
        const stream = await new Promise((ready, reject) =>
          zip.openReadStream(entry, (error, value) =>
            error ? reject(error) : ready(value),
          ),
        )
        const chunks = []

        for await (const chunk of stream) {
          chunks.push(chunk)
        }

        entries.set(entry.fileName.replace(new RegExp('^CodeR\\/'), ''), {
          content: Buffer.concat(chunks).toString('utf8'),
          mode: (entry.externalFileAttributes >>> 16) & 0o777,
        })

        zip.readEntry()
      } catch (error) {
        zip.close()

        reject(error)
      }
    })

    zip.readEntry()
  })

  return entries
}

test('一次编译交付各系统完整安装包，包内不含自更新清单', async (context) => {
  const { root, source, output } = await fixture(context)
  let installers = 0
  const options = {
    root,
    includeWindowsZip: true,
    now: new Date('2026-11-07T05:00:00Z'),
    packInstaller: async (payload, destination) => {
      installers += 1

      assert.equal(destination, output)

      assert.deepEqual(readdirSync(join(payload, 'runtime')).sort(), [
        'codex.json',
        'node',
      ])

      assert.equal(existsSync(join(payload, 'runtime/mihomo')), false)

      assert.equal(existsSync(join(payload, 'runtime/git')), false)

      return { file: 'isolated-synthetic-installer.exe' }
    },
  }
  const result = await packPreparedRelease(source, output, options)

  assert.equal(installers, 1)

  assert.equal(result.packages.length, 3)

  for (const packaged of result.packages) {
    const targets = systems[packaged.system]

    assert.equal(packaged.updateArchive, undefined)

    if (packaged.system.startsWith('linux')) {
      assert.ok(packaged.images.length)
      continue
    }
    const entries = await zipContents(packaged.file)
    const release = JSON.parse(entries.get('release.json').content)

    assert.equal(
      [...entries.keys()].some((name) =>
        new RegExp('^runtime\\/(?:claude|grok|gemini)\\/').test(name),
      ),
      false,
    )

    assert.equal(
      [...entries.keys()].some((name) => name.startsWith('runtime/git/')),
      false,
    )

    const desktopBinary = 'scripts/windows-desktop/CodeR.Desktop.bin'

    assert.equal(entries.has(desktopBinary), packaged.system === 'windows')

    assert.deepEqual(release.platforms, targets)

    assert.equal(release.macOffline, undefined)

    assert.equal(
      [...entries.keys()].some((name) =>
        name.startsWith('runtime/macos-bootstrap/'),
      ),
      false,
    )

    assert.equal(entries.has('update-manifest.json'), false)

    const proxyFiles = [...entries.keys()].filter((name) =>
      name.startsWith('runtime/mihomo/'),
    )

    assert.deepEqual(proxyFiles, [])

    if (packaged.system === 'macos') {
      assert.ok(entries.has('scripts/desktop-pet/xiaoma.zip'))
      const dependency = 'runtime/node-darwin-arm64/dependencies.tar.gz'

      assert.ok(entries.has(dependency))

      assert.deepEqual(
        JSON.parse(entries.get('runtime/codex.json').content).targets,
        targets,
      )

      assert.equal(
        [...entries.keys()].some((name) => name.includes('darwin-x64/')),
        false,
      )
    }

    if (packaged.system === 'windows') {
      assert.ok(entries.has('runtime/node/dependencies.tar.gz'))
    }

    for (const name of entries.keys()) {
      const node = new RegExp(
        '^runtime\\/node(?:-(darwin|linux)-(?:arm64|x64))?(?:\\/|$)',
      ).exec(name)
      const gitArchive = new RegExp(
        '^runtime\\/git\\/(win32|darwin|linux)-(?:arm64|x64)\\/',
      ).exec(name)

      if (gitArchive) {
        assert.equal(gitArchive[1], targets[0].split('-')[0])
      }

      if (node) {
        assert.equal(node[1] || 'win32', targets[0].split('-')[0])
      }
    }

    for (const target of targets) {
      if (!target.startsWith('win32')) {
        for (const name of [
          'bin/codex',
          'bin/codex-code-mode-host',
          'codex-path/rg',
          'codex-resources/voice/bin/codex-voice-host',
        ]) {
          const file = 'runtime/codex-' + target + '/' + name

          assert.equal(entries.get(file).mode, 0o755)
        }
      }

      if (packaged.system === 'linux') {
        assert.ok(packaged.images.length)

        assert.equal(entries.has('runtime/node-' + target + '/bin/node'), false)

        continue
      }

      assert.equal(entries.has('runtime/git/' + target + '/git.tar.gz'), false)
      const platform = target.split('-')[0]
      const node =
        platform === 'win32'
          ? 'runtime/node/node.exe'
          : 'runtime/node-' +
            target +
            (platform === 'linux' ? '/bin/node' : '/node')
      const npm =
        platform === 'win32'
          ? 'runtime/node/node_modules/npm/bin/npm-cli.js'
          : 'runtime/node-' +
            target +
            (platform === 'linux' ? '/lib' : '') +
            '/node_modules/npm/bin/npm-cli.js'

      assert.ok(entries.has(npm))

      assert.equal(entries.get(node).mode, platform === 'win32' ? 0o644 : 0o755)
    }
  }

  await assert.rejects(
    packPreparedRelease(source, output, options),
    new RegExp('已存在'),
  )

  assert.equal(installers, 1, '输出冲突时不得继续生成 EXE')
})

test('macOS 独立命令可共用输出目录，分别打包 M 系列和 Intel 的 Node/npm 与 Codex', async (context) => {
  const { root, source, output } = await fixture(context)
  const now = new Date('2026-11-07T05:00:00Z')

  for (const macArch of ['arm64', 'x64']) {
    const target = 'darwin-' + macArch
    const result = await packPreparedRelease(source, output, {
      root,
      now,
      macArch,
      packInstaller: () => assert.fail('macOS 单独打包不生成 Windows EXE'),
      packDocker: () => assert.fail('macOS 单独打包不生成 Docker 镜像'),
    })

    assert.equal(result.packages.length, 1)
    const { file } = result.packages[0]
    const entries = await zipContents(file)

    assert.equal(entries.has('update-manifest.json'), false)

    assert.ok(file.endsWith('-macOS-' + macArch + '.zip'))

    const proxy = 'runtime/mihomo/' + target + '/mihomo'

    assert.equal(entries.has(proxy), false)

    assert.equal(
      entries.get('runtime/node-' + target + '/dependencies.tar.gz').content,
      'synthetic-' + target,
    )

    assert.deepEqual(
      [...entries.keys()].filter((name) =>
        new RegExp('^runtime\\/node[^/]*\\/node(?:\\.exe)?$').test(name),
      ),
      ['runtime/node-' + target + '/node'],
    )

    assert.ok(
      entries.has(
        'runtime/node-' + target + '/node_modules/npm/bin/npm-cli.js',
      ),
    )

    assert.deepEqual(
      [...entries.keys()].filter((name) =>
        new RegExp('^runtime\\/codex-.*\\/bin\\/codex$').test(name),
      ),
      ['runtime/codex-' + target + '/bin/codex'],
    )
  }

  assert.equal(readdirSync(output).length, 2)
})

test('原生 Linux npm 打包一次准备混淆程序，分别生成带独立运行时的安装 ZIP', async (context) => {
  const { root, output } = await fixture(context)
  const cached = []
  let builds = 0
  const packageJson = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
  )

  assert.equal(packageJson.scripts['pack:linux'], 'node scripts/pack-linux.mjs')

  assert.equal(packageJson.scripts['pack:source'], undefined)
  const dependencies = {
    prepareRelease: async (destination, options) => {
      builds++

      assert.deepEqual(options, {
        root,
        runtimeDirectory: false,
        windowsDesktop: false,
      })

      mkdirSync(join(destination, 'scripts'), { recursive: true })

      writeFileSync(join(destination, 'release.json'), '{"product":"CodeR"}')

      writeFileSync(
        join(destination, 'Start-CodeR.sh'),
        '#!/usr/bin/env bash\n',
      )

      writeFileSync(join(destination, 'scripts/install-linux.mjs'), 'export {}')

      writeFileSync(
        join(destination, 'scripts/delivery-files.json'),
        JSON.stringify(['Start-CodeR.sh', 'scripts/install-linux.mjs']),
      )
    },
    cachedNodeArchive: async (version, file, options) => {
      assert.equal(options.offline, true)

      cached.push(file)
      const name = file.slice(0, -'.tar.gz'.length)
      const archive = join(root, file)

      for (const entry of [
        'bin/node',
        'LICENSE',
        'lib/node_modules/npm/bin/npm-cli.js',
      ]) {
        const target = join(root, name, entry)

        mkdirSync(dirname(target), { recursive: true })

        writeFileSync(target, version + ' ' + name)
      }

      execFileSync('tar', ['-czf', archive, '-C', root, name])

      return archive
    },
    bundleCodex: async (destination, [target]) => {
      const binary = join(destination, 'runtime/codex-' + target, 'bin/codex')

      mkdirSync(dirname(binary), { recursive: true })

      writeFileSync(binary, target)
    },
    bundleDependencies: async (destination, target) => {
      writeFileSync(
        join(destination, 'runtime/node-' + target, 'dependencies.tar.gz'),
        target,
      )
    },
  }
  const files = await packLinux({ root, outputDirectory: output }, dependencies)

  assert.equal(builds, 1)

  assert.equal(files.length, 2)

  assert.deepEqual(cached, [
    'node-' + process.version + '-linux-x64.tar.gz',
    'node-' + process.version + '-linux-arm64.tar.gz',
  ])

  for (const [file, arch, target] of [
    [files[0], 'amd64', 'linux-x64'],
    [files[1], 'arm64', 'linux-arm64'],
  ]) {
    const entries = await zipContents(file)

    assert.ok(file.endsWith('-Linux-Native-' + arch + '.zip'))

    assert.deepEqual(
      JSON.parse(entries.get('release.json').content).platforms,
      [target],
    )

    assert.equal(entries.get('Start-CodeR.sh').mode, 0o755)

    assert.equal(
      entries.get('runtime/node-' + target + '/bin/node').mode,
      0o755,
    )

    assert.ok(
      entries.has(
        'runtime/node-' + target + '/lib/node_modules/npm/bin/npm-cli.js',
      ),
    )

    assert.equal(
      entries.get('runtime/codex-' + target + '/bin/codex').mode,
      0o755,
    )

    assert.equal(
      [...entries.keys()].filter((name) =>
        new RegExp('^runtime\\/node-.*\\/bin\\/node$').test(name),
      ).length,
      1,
    )

    assert.equal(entries.has('update-manifest.json'), false)

    assert.equal(
      entries.get('runtime/node-' + target + '/dependencies.tar.gz').content,
      target,
    )
  }
  const armOnly = join(root, 'arm-only')

  cached.length = 0

  const armPackages = await packLinux(
    { root, arch: 'arm64', outputDirectory: armOnly },
    dependencies,
  )

  assert.equal(armPackages.length, 1)

  assert.notEqual(basename(armPackages[0]), basename(files[1]))

  assert.equal(existsSync(join(root, '.coder/package-state')), false)

  assert.deepEqual(cached, ['node-' + process.version + '-linux-arm64.tar.gz'])
})

test('单独打包 Docker ARM64 时只准备该架构的完整部署包', async (context) => {
  const { root, source, output } = await fixture(context)
  const result = await packPreparedRelease(source, output, {
    root,
    dockerArch: 'arm64',
    packInstaller: () => assert.fail('Docker 单独打包不生成 Windows EXE'),
  })

  assert.equal(result.packages.length, 1)
  const [packaged] = result.packages

  assert.equal(packaged.updateArchive, undefined)

  assert.equal(packaged.system, 'linux-arm64')

  assert.deepEqual(
    packaged.images.map((entry) => entry.platform),
    ['linux/arm64'],
  )
})

test('默认生成 Mac M 系列 ZIP、Linux Docker amd64，同时为 EXE 保留完整 Windows 目录', async (context) => {
  const { root, source, output } = await fixture(context)
  let installers = 0
  const result = await packPreparedRelease(source, output, {
    root,
    packInstaller: async (payload) => {
      installers += 1

      assert.ok(existsSync(join(payload, 'runtime/node/node.exe')))

      assert.equal(existsSync(join(payload, 'runtime/git')), false)

      assert.equal(existsSync(join(payload, 'runtime/grok')), false)

      assert.equal(existsSync(join(payload, 'runtime/claude')), false)

      return { file: 'isolated-synthetic-installer.exe' }
    },
  })

  assert.deepEqual(
    result.packages.map((entry) => entry.system),
    ['macos', 'linux'],
  )

  assert.equal(installers, 1)

  assert.equal(result.installer.file, 'isolated-synthetic-installer.exe')

  assert.deepEqual(
    result.packages[1].images.map((entry) => entry.platform),
    ['linux/amd64'],
  )

  assert.deepEqual(
    readdirSync(output).sort(),
    [
      'synthetic-docker-amd64.tar.gz',
      result.packages[0].file.split(new RegExp('[\\\\/]')).at(-1),
    ].sort(),
  )

  assert.equal(result.packages[1].updateArchive, undefined)

  assert.equal(existsSync(join(root, '.coder/docker-update-artifacts')), false)
})

test('跳过 Linux 时只生成 macOS ZIP 并调用 Windows EXE 打包', async (context) => {
  const { root, source, output } = await fixture(context)
  const installer = { file: 'synthetic-installer.exe' }
  const result = await packPreparedRelease(source, output, {
    root,
    skipLinux: true,
    codexVersion: '0.179.0',
    packInstaller: async (payload, _output, options) => {
      assert.ok(existsSync(join(payload, 'runtime/node/node.exe')))

      assert.equal(options.codexVersion, '0.179.0')

      return installer
    },
  })

  assert.deepEqual(
    result.packages.map((entry) => entry.system),
    ['macos'],
  )

  assert.deepEqual(result.installer, installer)

  const files = await zipContents(result.packages[0].file)

  assert.equal(
    JSON.parse(files.get('runtime/codex.json').content).version,
    '0.179.0',
  )

  assert.deepEqual(readdirSync(output), [basename(result.packages[0].file)])
})

test('首次准备 Apple 芯片 Mac 的 Node 运行包，后续打包复用已校验缓存', async (context) => {
  const { root } = await fixture(context)
  const name = 'node-' + process.version + '-darwin-arm64'
  const archive = name + '.tar.gz'
  const files = ['bin/node', 'LICENSE', 'lib/node_modules/npm/bin/npm-cli.js']

  for (const file of files) {
    const path = join(root, name, file)

    mkdirSync(dirname(path), { recursive: true })

    writeFileSync(path, file)
  }

  execFileSync('tar', ['-czf', join(root, archive), '-C', root, name])

  const bytes = readFileSync(join(root, archive))
  const checksum = createHash('sha256').update(bytes).digest('hex')
  const requests = []

  const runtimeOptions = {
    includeWindows: false,
    dockerLinux: true,
    macTargets: ['darwin-arm64'],
    cachedArchive: (version, file, options) =>
      cachedNodeArchive(version, file, {
        ...options,
        cacheDirectory: join(root, 'node-cache'),
        legacyDirectory: '',
        fetch: async (url) => {
          const fileName = basename(url)

          requests.push(fileName)

          return new Response(
            fileName === 'SHASUMS256.txt' ? `${checksum}  ${archive}\n` : bytes,
          )
        },
      }),
  }

  await assert.rejects(
    addReleaseRuntimes(join(root, 'offline'), root, false, runtimeOptions),
    new RegExp('缺少 Node 校验清单'),
  )

  assert.deepEqual(requests, [])

  for (const attempt of [1, 2]) {
    const staging = join(root, 'runtime-staging-' + attempt)

    await addReleaseRuntimes(staging, staging, false, {
      ...runtimeOptions,
      prepareRuntimes: true,
    })

    const runtime = join(staging, 'runtime/node-darwin-arm64')

    assert.equal(readFileSync(join(runtime, 'node'), 'utf8'), 'bin/node')

    assert.ok(existsSync(join(runtime, 'node_modules/npm/bin/npm-cli.js')))
  }

  assert.deepEqual(requests, ['SHASUMS256.txt', archive])
})

test('Docker 打包预检要求 Linux 引擎可用', async () => {
  await checkDockerLinuxEngine(async (command, args) => {
    assert.equal(command, 'docker')

    assert.deepEqual(args, ['version', '--format', '{{.Server.Os}}'])

    return { stdout: 'linux\r\n' }
  })

  await assert.rejects(
    checkDockerLinuxEngine(async () => ({ stdout: 'windows\n' })),
    new RegExp('切换到 Linux 容器'),
  )

  const cause = new Error('daemon unavailable')

  await assert.rejects(
    checkDockerLinuxEngine(async () => {
      throw cause
    }),
    { message: new RegExp('无法连接 Docker 引擎'), cause },
  )
})

test(
  'PowerShell 入口传递打包开关和带空格输出路径',
  { skip: process.platform !== 'win32' },
  async (context) => {
    const { root } = await fixture(context)
    const scripts = join(root, 'entrypoint/scripts')
    const output = join(root, 'desktop with spaces')

    mkdirSync(scripts, { recursive: true })

    copyFileSync(
      new URL('../pack-release.ps1', import.meta.url),
      join(scripts, 'pack-release.ps1'),
    )

    writeFileSync(
      join(scripts, 'setup-runtime.ps1'),
      "function Resolve-SetupNode { param($directory, $Workspace) return '" +
        process.execPath.replaceAll("'", "''") +
        "' }",
    )

    writeFileSync(
      join(scripts, 'pack-release.mjs'),
      'console.log(JSON.stringify(process.argv.slice(2)))',
    )
    const result = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(scripts, 'pack-release.ps1'),
        '-OutputDirectory',
        output,
        '-IncludeWindowsZip',
        '-SkipLinux',
        '-PrepareRuntimes',
        '-CodexVersion',
        '0.179.0',
      ],
      { encoding: 'utf8', windowsHide: true },
    )

    assert.deepEqual(JSON.parse(result.trim()), [
      '--output-directory',
      output,
      '--include-windows-zip',
      '--skip-linux',
      '--prepare-runtimes',
      '--codex-version',
      '0.179.0',
    ])
  },
)

test('分包拒绝未知系统、覆盖已有目录和缺失架构，不产生伪完整 ZIP', async (context) => {
  const { root, source } = await fixture(context)
  const destination = join(root, 'invalid')

  assert.throws(
    () => stageReleasePlatform(source, destination, 'unknown'),
    new RegExp('系统无效'),
  )

  assert.throws(
    () => stageReleasePlatform(source, source, 'windows'),
    new RegExp('已存在'),
  )

  rmSync(join(source, 'runtime/node-linux-x64/bin/node'))

  assert.throws(
    () => stageReleasePlatform(source, destination, 'linux'),
    new RegExp('缺少对应运行环境'),
  )

  assert.equal(existsSync(destination), false)
})

test('直接 EXE 入口复制公共交付目录时只携带 Windows Node，过滤旧代理内核', async (context) => {
  const { root, source } = await fixture(context)
  const destination = join(root, 'exe-payload')

  copyWindowsInstallerPayload(source, destination)

  assert.deepEqual(readdirSync(join(destination, 'runtime')).sort(), ['node'])

  assert.deepEqual(
    readFileSync(join(destination, 'scripts/desktop-pet/xiaoma.zip')),
    readFileSync(join(source, 'scripts/desktop-pet/xiaoma.zip')),
  )

  assert.equal(existsSync(join(destination, 'runtime/mihomo')), false)

  assert.deepEqual(
    JSON.parse(readFileSync(join(destination, 'release.json'), 'utf8'))
      .platforms,
    ['win32-x64'],
  )

  assert.equal(
    Object.keys(
      JSON.parse(
        readFileSync(join(source, 'runtime/git/manifest.json'), 'utf8'),
      ).targets,
    ).length,
    5,
  )
})
