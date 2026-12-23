import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { projectRoot } from '../../config/local.mjs'

test('APP 独立安装的锁文件与移动端依赖声明一致', () => {
  const mobile = join(projectRoot, 'apps/mobile')
  const manifest = JSON.parse(
    readFileSync(join(mobile, 'package.json'), 'utf8'),
  )
  const lock = JSON.parse(
    readFileSync(join(mobile, 'package-lock.json'), 'utf8'),
  )

  for (const key of ['dependencies', 'devDependencies']) {
    assert.deepEqual(lock.packages[''][key], manifest[key])
  }
})

/** 建立独立的项目、私有配置和 HBuilderX 占位文件，测试不会运行真实 CLI。
 * @param context 测试生命周期。
 */
function fixture(context) {
  const root = mkdtempSync(join(tmpdir(), 'coder-mobile-pack-test-'))
  const workspace = join(root, 'Workspace with spaces')
  const directory = join(root, '私有配置')
  const builder = join(root, 'HBuilderX fixture')
  const desktop = join(root, 'Desktop fixture')

  for (const name of [
    'config/local.mjs',
    'scripts/pack-mobile-cloud.ps1',
    'scripts/setup-hbuilder.mjs',
    'scripts/mobile-cloud-artifact.ps1',
    'scripts/install-mobile-pack-shortcut.ps1',
  ]) {
    const path = join(workspace, name)

    mkdirSync(dirname(path), { recursive: true })

    copyFileSync(join(projectRoot, name), path)
  }

  for (const path of [
    directory,
    builder,
    desktop,
    join(workspace, 'apps/mobile/src'),
    join(workspace, 'apps/mobile/node_modules/@dcloudio/vite-plugin-uni/bin'),
  ]) {
    mkdirSync(path, { recursive: true })
  }
  const configuration = {
    project: '.',
    platform: 'android',
    android: {
      packagename: 'com.fixture.pack',
      androidpacktype: '3',
      channels: '',
    },
  }
  const privateFile = join(directory, 'pack.android.local.json')
  const legacyFile = join(workspace, 'apps/mobile/pack.android.local.json')

  writeFileSync(privateFile, JSON.stringify(configuration))

  writeFileSync(join(builder, 'cli.exe'), 'fixture-only, must never execute')

  writeFileSync(
    join(builder, 'HBuilderX.exe'),
    'fixture-only, must never execute',
  )

  const compiler = join(
    workspace,
    'apps/mobile/node_modules/@dcloudio/vite-plugin-uni/bin/uni.js',
  )
  const packageSource = JSON.stringify({
    devDependencies: { '@dcloudio/vite-plugin-uni': '1.0.0' },
  })
  const installLog = join(root, 'npm-calls.jsonl')
  const npm = join(root, 'fixture-npm.mjs')

  writeFileSync(compiler, 'fixture-only, must never compile')

  writeFileSync(join(dirname(compiler), '../package.json'), '{}')

  writeFileSync(join(workspace, 'apps/mobile/package.json'), packageSource)

  writeFileSync(join(workspace, 'apps/mobile/package-lock.json'), '{}')

  writeFileSync(
    npm,
    `import fs from 'node:fs'
import path from 'node:path'
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(installLog)}, JSON.stringify(args) + '\\n')
if (process.env.CODER_TEST_NPM_FAIL === '1') process.exit(17)
const plugin = path.join(process.cwd(), 'node_modules/@dcloudio/vite-plugin-uni')
fs.mkdirSync(path.join(plugin, 'bin'), { recursive: true })
fs.writeFileSync(path.join(plugin, 'bin/uni.js'), 'fixture-only')
fs.writeFileSync(path.join(plugin, 'package.json'), '{}')
`,
  )

  writeFileSync(
    join(workspace, 'apps/mobile/src/manifest.json'),
    JSON.stringify({
      appid: '__UNI_FIXTURE',
      'app-plus': {
        distribute: {
          android: { packagename: configuration.android.packagename },
        },
      },
    }),
  )

  context.after(() => {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

    rmSync(root, { recursive: true, force: true })
  })

  return {
    root,
    workspace,
    directory,
    builder,
    desktop,
    privateFile,
    legacyFile,
    configuration,
    compiler,
    installLog,
    env: { ...process.env, CODER_CONFIG_DIR: directory, npm_execpath: npm },
  }
}

/** 运行真实的配置路径解析命令，只读取当前测试文件。
 * @param app 独立的测试项目。
 * @param path 可选的旧快捷方式或显式配置路径。
 */
function configPath(app, path) {
  return execFileSync(
    process.execPath,
    [
      join(app.workspace, 'config/local.mjs'),
      'mobile-pack',
      ...(path ? [path] : []),
    ],
    { env: app.env, encoding: 'utf8' },
  ).trim()
}

/** 在 Windows PowerShell 中运行只读校验或隔离目录内的快捷方式操作。
 * @param app 独立的测试项目和环境。
 * @param args 固定的脚本和独立参数。
 */
function powershell(app, args) {
  return spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args],
    {
      env: Object.fromEntries(
        Object.entries(app.env).filter(
          ([name]) => name.toUpperCase() !== 'PSMODULEPATH',
        ),
      ),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    },
  )
}

test('Android 打包默认和旧快捷方式路径均优先读取已迁移私有配置，未迁移时兼容原文件', (context) => {
  const app = fixture(context)

  assert.equal(configPath(app), app.privateFile)

  assert.equal(configPath(app, app.legacyFile), app.privateFile)

  writeFileSync(app.legacyFile, JSON.stringify(app.configuration))

  assert.equal(configPath(app, app.legacyFile), app.privateFile)

  rmSync(app.privateFile)

  assert.equal(configPath(app), app.legacyFile)

  assert.equal(configPath(app, app.legacyFile), app.legacyFile)
})

test('显式自定义 Android 配置即使同名或缺失，也不替换为其他配置', (context) => {
  const app = fixture(context)
  const custom = join(app.root, 'pack.android.local.json')

  assert.equal(configPath(app, custom), custom)

  writeFileSync(custom, JSON.stringify(app.configuration))

  assert.equal(configPath(app, custom), custom)
})

test(
  'Android 云打包只读检查不安装，实际打包在连接 HBuilderX 前恢复依赖',
  { skip: process.platform !== 'win32' },
  (context) => {
    const app = fixture(context)
    const args = [
      '-File',
      join(app.workspace, 'scripts/pack-mobile-cloud.ps1'),
      '-HBuilderXPath',
      app.builder,
      '-ConfigPath',
      app.privateFile,
      '-NodePath',
      process.execPath,
      '-OutputDirectory',
      app.desktop,
    ]

    rmSync(app.compiler)

    const check = powershell(app, [...args, '-CheckOnly'])

    assert.notEqual(check.status, 0)

    assert.match(check.stderr, new RegExp('实际打包时会自动恢复依赖'))

    assert.equal(existsSync(app.installLog), false)

    writeFileSync(
      join(app.workspace, 'scripts/mobile-cloud-artifact.ps1'),
      'function Wait-MobileCloudIdeReady { throw "IDE-READY-FIXTURE" }',
    )

    const pack = powershell(app, args)

    assert.notEqual(pack.status, 0)

    assert.match(pack.stderr, new RegExp('IDE-READY-FIXTURE'))

    assert.ok(existsSync(app.compiler))

    assert.ok(existsSync(app.installLog))
  },
)

for (const mode of ['default', 'legacy-shortcut', 'custom', 'missing-custom']) {
  test(
    '真实云打包入口只读校验配置迁移兼容且不执行 CLI：' + mode,
    { skip: process.platform !== 'win32' },
    (context) => {
      const app = fixture(context)
      const custom = join(app.root, 'custom.json')

      if (mode === 'custom') {
        writeFileSync(custom, JSON.stringify(app.configuration))
      }
      const config = mode === 'legacy-shortcut' ? app.legacyFile : custom
      const result = powershell(app, [
        '-File',
        join(app.workspace, 'scripts/pack-mobile-cloud.ps1'),
        '-HBuilderXPath',
        app.builder,
        '-NodePath',
        mode === 'custom' || mode === 'missing-custom'
          ? join(app.root, 'node-not-installed.exe')
          : process.execPath,
        '-OutputDirectory',
        app.desktop,
        '-CheckOnly',
        ...(mode === 'default' ? [] : ['-ConfigPath', config]),
      ])

      if (mode === 'missing-custom') {
        assert.notEqual(result.status, 0)

        assert.ok(result.stderr.includes(custom), result.stderr)
      } else {
        assert.equal(result.status, 0, result.stderr)

        assert.ok(
          result.stdout.includes(mode === 'custom' ? custom : app.privateFile),
          result.stdout,
        )

        assert.match(result.stdout, new RegExp('未启动编译或提交云打包'))
      }
    },
  )
}

for (const mode of ['missing-appid', 'missing-package', 'package-mismatch']) {
  test(
    '打包配置校验明确区分 AppID 和包名错误且不改写配置：' + mode,
    { skip: process.platform !== 'win32' },
    (context) => {
      const app = fixture(context)
      const manifestPath = join(app.workspace, 'apps/mobile/src/manifest.json')
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))

      if (mode === 'missing-appid') {
        manifest.appid = ''
      } else if (mode === 'missing-package') {
        delete manifest['app-plus'].distribute.android.packagename
      } else {
        app.configuration.android.packagename = 'com.fixture.previous'
      }

      writeFileSync(manifestPath, JSON.stringify(manifest))

      writeFileSync(app.privateFile, JSON.stringify(app.configuration))

      const result = powershell(app, [
        '-File',
        join(app.workspace, 'scripts/pack-mobile-cloud.ps1'),
        '-HBuilderXPath',
        app.builder,
        '-ConfigPath',
        app.privateFile,
        '-OutputDirectory',
        app.desktop,
        '-CheckOnly',
      ])

      assert.notEqual(result.status, 0)

      if (mode === 'missing-appid') {
        assert.match(
          result.stderr,
          new RegExp('manifest\\.json.*uni-app AppID'),
        )

        assert.doesNotMatch(result.stderr, new RegExp('包名'))
      } else if (mode === 'missing-package') {
        assert.match(result.stderr, new RegExp('manifest\\.json.*Android 包名'))
      } else {
        assert.match(result.stderr, new RegExp('Android 包名不一致'))

        assert.ok(result.stderr.includes('com.fixture.previous'), result.stderr)

        assert.ok(result.stderr.includes('com.fixture.pack'), result.stderr)

        assert.ok(
          result.stderr
            .replace(new RegExp('\\r?\\n[ \\t]*', 'g'), '')
            .includes(app.privateFile),
          result.stderr,
        )

        assert.doesNotMatch(result.stderr, new RegExp('AppID'))
      }

      assert.equal(
        readFileSync(app.privateFile, 'utf8'),
        JSON.stringify(app.configuration),
      )

      assert.equal(readFileSync(manifestPath, 'utf8'), JSON.stringify(manifest))
    },
  )
}

test(
  '快捷方式安装器读取私有配置，新入口不再固定旧路径，只写测试桌面',
  { skip: process.platform !== 'win32' },
  (context) => {
    const app = fixture(context)
    const result = powershell(app, [
      '-File',
      join(app.workspace, 'scripts/install-mobile-pack-shortcut.ps1'),
      '-HBuilderXPath',
      app.builder,
      '-NodePath',
      process.execPath,
      '-Desktop',
      app.desktop,
    ])

    assert.equal(result.status, 0, result.stderr)
    const shortcut = join(
      app.desktop,
      'HBuilderX 打包 mobile（云端证书·无渠道）.lnk',
    )
    const inspect = join(app.root, 'inspect.ps1')

    writeFileSync(
      inspect,
      '\uFEFFparam([string]$Path)\n[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)\n$link = (New-Object -ComObject WScript.Shell).CreateShortcut($Path)\nWrite-Output $link.Arguments\n',
    )
    const argumentsResult = powershell(app, [
      '-File',
      inspect,
      '-Path',
      shortcut,
    ])

    assert.equal(argumentsResult.status, 0, argumentsResult.stderr)

    assert.ok(argumentsResult.stdout.includes(process.execPath))

    assert.ok(
      argumentsResult.stdout.includes(
        join(app.workspace, 'scripts/pack-mobile-cloud.ps1'),
      ),
    )

    assert.equal(argumentsResult.stdout.includes('-ConfigPath'), false)

    assert.equal(
      readFileSync(app.privateFile, 'utf8'),
      JSON.stringify(app.configuration),
    )
  },
)
