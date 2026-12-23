import assert from 'node:assert/strict'
import test from 'node:test'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
  readdirSync,
  writeSync,
} from 'node:fs'
import { join, dirname, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { projectRoot } from '../../config/local.mjs'
import { packStandalone, parseStandaloneOptions } from '../pack-standalone.mjs'
import { exportSource } from '../export-source.mjs'
import { extractArchive } from '../archive.mjs'

/** 准备隔离的完整交付文件集合，不使用真实 Node 缓存、密钥或构建服务。
 * @param context 当前测试清理生命周期。
 */
function fixture(context) {
  const directory = mkdtempSync(join(tmpdir(), 'coder-standalone-test-'))
  const root = join(directory, 'project')
  const output = join(directory, 'output')
  const privateDirectory = join(directory, 'private')
  const required = JSON.parse(
    readFileSync(join(projectRoot, 'scripts/delivery-files.json'), 'utf8'),
  )

  for (const name of required) {
    const target = join(root, name)

    mkdirSync(dirname(target), { recursive: true })

    writeFileSync(target, readFileSync(join(projectRoot, name)))
  }

  mkdirSync(join(root, '.coder/package-state'), { recursive: true })

  writeFileSync(
    join(root, '.coder/package-state/baseline.json'),
    'untouched baseline',
  )

  writeFileSync(
    join(root, 'CodeR-source.manifest.json'),
    'untouched root metadata',
  )

  writeFileSync(
    join(root, 'config/update.json'),
    'invalid publishing configuration must not be parsed',
  )

  context.after(() => {
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))

    rmSync(directory, { recursive: true, force: true })
  })

  return { directory, root, output, privateDirectory }
}

for (const flavor of ['release']) {
  test(
    flavor + ' 普通完整包只生成 ZIP，关闭更新、不读取发布源、不修改任何基线',
    async (context) => {
      const value = fixture(context)
      let prepared
      let runtimes = 0
      const network = context.mock.method(globalThis, 'fetch', async () => {
        assert.fail('普通包不能发起网络或 FTP 查询')
      })
      const result = await packStandalone(
        { ...value, flavor, onProgress: () => {} },
        {
          bundleDependencies: async (directory, target) => {
            const runtime = join(
              directory,
              target === 'win32-x64'
                ? 'runtime/node'
                : 'runtime/node-' + target,
            )

            mkdirSync(runtime, { recursive: true })

            writeFileSync(join(runtime, 'dependencies.tar.gz'), target)
          },
          bundleCodex: async (_directory, targets) => {
            assert.deepEqual(targets, [
              'win32-x64',
              'darwin-arm64',
              'darwin-x64',
              'linux-arm64',
              'linux-x64',
            ])
          },
          prepareRelease: async (directory, options) => {
            assert.equal(options.runtimeDirectory, false)

            exportSource(directory, options.root, value.privateDirectory, {
              updates: options.updates,
            })

            writeFileSync(
              join(directory, 'release.json'),
              JSON.stringify({ product: 'CodeR', id: 'fixture' }),
            )
          },
          addRuntimes: async (directory, _staging, windowsOnly) => {
            prepared = directory

            runtimes++

            assert.equal(windowsOnly, false)

            for (const name of [
              'runtime/node/node.exe',
              'runtime/node-darwin-arm64/node',
              'runtime/node-darwin-x64/node',
            ]) {
              mkdirSync(dirname(join(directory, name)), { recursive: true })

              writeFileSync(join(directory, name), 'isolated runtime fixture')
            }
          },
        },
      )

      assert.equal(runtimes, 1)

      assert.match(
        result.file,
        new RegExp('CodeR-' + flavor + '-standalone-\\d+\\.zip$'),
      )

      assert.deepEqual(readdirSync(value.output), [
        result.file.slice(value.output.length + 1),
      ])

      assert.equal(existsSync(prepared), false)

      assert.equal(
        readFileSync(
          join(value.root, '.coder/package-state/baseline.json'),
          'utf8',
        ),
        'untouched baseline',
      )

      assert.equal(
        readFileSync(join(value.root, 'CodeR-source.manifest.json'), 'utf8'),
        'untouched root metadata',
      )
      const extracted = join(value.directory, 'extracted')

      await extractArchive(result.file, extracted)

      for (const name of [
        'update-manifest.json',
        '.coder-version.json',
        'config/update.json',
        'Update-CodeR.cmd',
        'Update-CodeR.command',
      ]) {
        assert.equal(existsSync(join(extracted, name)), false, name)
      }

      assert.ok(existsSync(join(extracted, 'Start-CodeR.command')))

      assert.ok(existsSync(join(extracted, 'runtime/node-darwin-arm64/node')))

      for (const target of [
        'win32-x64',
        'darwin-arm64',
        'darwin-x64',
        'linux-arm64',
        'linux-x64',
      ]) {
        const runtime =
          target === 'win32-x64' ? 'runtime/node' : 'runtime/node-' + target

        assert.equal(
          readFileSync(join(extracted, runtime, 'dependencies.tar.gz'), 'utf8'),
          target,
        )
      }

      assert.equal(network.mock.callCount(), 0)

      const required = JSON.parse(
        readFileSync(join(extracted, 'scripts/delivery-files.json'), 'utf8'),
      )

      assert.equal(
        required.some((name) => name.startsWith('Update-CodeR')),
        false,
      )
    },
  )
}

test('压缩失败删除本次不完整 ZIP、清理暂存，保留原始发布基线', async (context) => {
  const value = fixture(context)
  let staging

  await assert.rejects(
    packStandalone(
      { ...value, windowsOnly: true, onProgress: () => {} },
      {
        bundleDependencies: async () => {},
        bundleCodex: async () => {},
        prepareRelease: async (directory, options) =>
          exportSource(directory, options.root, value.privateDirectory, {
            updates: false,
          }),
        addRuntimes: async (_directory, temporary, windowsOnly) => {
          staging = temporary

          assert.equal(windowsOnly, true)
        },
        writeZip: async (_directory, _file, options) => {
          writeSync(options.fd, 'partial archive')

          throw new Error('fixture compression failure')
        },
      },
    ),
    new RegExp('fixture compression failure'),
  )

  assert.deepEqual(readdirSync(value.output), [])

  assert.equal(existsSync(staging), false)

  assert.equal(
    readFileSync(
      join(value.root, '.coder/package-state/baseline.json'),
      'utf8',
    ),
    'untouched baseline',
  )
})

test('普通包命令只接受形式、输出路径和平台参数，帮助不触发打包', () => {
  const script = join(projectRoot, 'scripts/pack-standalone.mjs')

  assert.deepEqual(
    parseStandaloneOptions([
      '--flavor',
      'release',
      '--output-directory',
      'path with spaces',
      '--windows-only',
    ]),
    {
      flavor: 'release',
      output: 'path with spaces',
      windowsOnly: true,
    },
  )

  for (const args of [
    ['--upload', 'true'],
    ['--base', 'manifest.json'],
    ['--kind', 'incremental'],
    ['--flavor', 'invalid'],
    ['--flavor', 'source'],
    ['--output'],
  ]) {
    assert.throws(() => parseStandaloneOptions(args))
  }

  for (const flavor of ['release']) {
    const result = spawnSync(
      process.execPath,
      [script, '--flavor', flavor, '--help'],
      { encoding: 'utf8', windowsHide: true },
    )

    assert.equal(result.status, 0, result.stderr)

    assert.match(result.stdout, new RegExp('独立交付包'))
  }
})

for (const [flavor, label] of [['release', 'Release']]) {
  test(
    flavor + ' 新 VBS 调用对应 CMD，保留特殊目录和失败退出码',
    { skip: process.platform !== 'win32' },
    (context) => {
      const value = fixture(context)
      const directory = join(value.directory, "CodeR's & Pack")
      const name = 'Pack-CodeR-' + label + '-Standalone'

      mkdirSync(directory)

      writeFileSync(
        join(directory, name + '.vbs'),
        readFileSync(join(projectRoot, name + '.vbs')),
      )

      for (const code of [0, 23]) {
        writeFileSync(
          join(directory, name + '.cmd'),
          '@echo off\r\necho ready>executed.txt\r\nexit /b ' + code + '\r\n',
        )
        const result = spawnSync(
          'cscript.exe',
          ['//NoLogo', join(directory, name + '.vbs')],
          { cwd: value.directory, encoding: 'utf8', windowsHide: true },
        )

        assert.equal(result.status, code, result.stderr)

        assert.equal(
          readFileSync(join(directory, 'executed.txt'), 'utf8').trim(),
          'ready',
        )
      }

      rmSync(join(directory, name + '.cmd'))
      const missing = spawnSync(
        'cscript.exe',
        ['//NoLogo', join(directory, name + '.vbs')],
        { encoding: 'utf8', windowsHide: true },
      )

      assert.equal(missing.status, 1)
      const metadata = JSON.parse(
        readFileSync(join(projectRoot, 'package.json'), 'utf8'),
      )

      assert.equal(
        metadata.scripts['pack:' + flavor + '-standalone'],
        'node scripts/pack-standalone.mjs --flavor ' + flavor,
      )

      assert.match(
        readFileSync(join(projectRoot, name + '.cmd'), 'utf8'),
        new RegExp('pack-standalone\\.ps1" -Flavor ' + flavor),
      )
    },
  )
}

test(
  'Windows PowerShell 普通包入口传递形式、特殊输出路径和平台参数并返回实际退出码',
  { skip: process.platform !== 'win32' },
  (context) => {
    const value = fixture(context)
    const directory = join(value.directory, "CodeR's & Pack", 'scripts')
    const record = join(value.directory, 'arguments.json')

    mkdirSync(directory, { recursive: true })

    writeFileSync(
      join(directory, 'pack-standalone.ps1'),
      readFileSync(join(projectRoot, 'scripts/pack-standalone.ps1')),
    )

    writeFileSync(
      join(directory, 'setup-runtime.ps1'),
      "function Resolve-SetupNode { return '" +
        process.execPath.replaceAll("'", "''") +
        "' }\n",
    )

    writeFileSync(
      join(directory, 'pack-standalone.mjs'),
      "import { writeFileSync } from 'node:fs';\n" +
        'writeFileSync(process.env.CODER_TEST_RECORD, JSON.stringify(process.argv.slice(2)));\n' +
        'process.exit(Number(process.env.CODER_TEST_EXIT));\n',
    )

    for (const flavor of ['release']) {
      for (const code of [0, 23]) {
        const result = spawnSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            join(directory, 'pack-standalone.ps1'),
            '-Flavor',
            flavor,
            '-OutputDirectory',
            "output's & spaces",
            '-WindowsOnly',
          ],
          {
            encoding: 'utf8',
            windowsHide: true,
            env: {
              ...process.env,
              CODER_TEST_RECORD: record,
              CODER_TEST_EXIT: String(code),
            },
          },
        )

        assert.equal(result.status, code, result.stderr)

        assert.deepEqual(JSON.parse(readFileSync(record, 'utf8')), [
          '--flavor',
          flavor,
          '--output-directory',
          "output's & spaces",
          '--windows-only',
        ])
      }
    }
  },
)
