import assert from 'node:assert/strict'
import test from 'node:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { parseEnv } from 'node:util'
import { prepareCodexCli } from '../first-start-config.mjs'

/** 隔离安装目录并模拟官方 npm 与 CLI，保留真实文件查找及配置写入。
 * @param context 测试生命周期。
 */
function fixture(context) {
  const root = mkdtempSync(join(tmpdir(), 'coder-codex-install-'))
  const workspace = join(root, 'CodeR 中文')
  const directory = join(root, 'private')
  const file = join(directory, 'agent.env')
  const name = process.platform === 'win32' ? 'codex.exe' : 'codex'
  const current = join(root, 'old', name)
  const bundled = join(
    workspace,
    'runtime/windows-clis/node_modules/@openai/codex/vendor/bin',
    name,
  )
  const versions = new Map()
  const calls = []
  const state = { latest: '0.170.0', failure: '', installed: '0.170.0' }

  mkdirSync(directory, { recursive: true })

  mkdirSync(workspace, { recursive: true })

  writeFileSync(file, '# preserve\nAGENT_PORT=8787\nCODEX_BIN="old"\n')

  /** 创建不会执行的程序占位文件及模拟运行版本。
   * @param binary 占位程序路径。
   * @param version 模拟程序返回的版本。
   */
  function program(binary, version) {
    mkdirSync(dirname(binary), { recursive: true })

    writeFileSync(binary, 'fixture-only')

    versions.set(binary, version)
  }

  program(current, '0.159.3')

  context.after(() => {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

    rmSync(root, { recursive: true, force: true })
  })
  const options = {
    workspace,
    directory,
    nodePath: process.execPath,
    npmPath: join(root, 'npm-cli.js'),
    environment: { CODEX_BIN: current },
    resolveBinary: (environment) => environment.CODEX_BIN,
    execute: async (binary, args) => {
      calls.push({ binary, args })

      if (args.includes('view')) {
        if (state.failure === 'network') {
          throw new Error('fixture network timeout')
        }

        return { stdout: JSON.stringify(state.latest) }
      }

      if (args.includes('install')) {
        if (state.failure === 'install') {
          throw new Error('fixture npm failure')
        }
        const prefix = args[args.indexOf('--prefix') + 1]

        if (state.failure !== 'missing') {
          program(
            join(prefix, 'node_modules/@openai/codex/vendor/bin', name),
            state.installed,
          )
        }

        return { stdout: '' }
      }

      assert.deepEqual(args, ['--version'])

      if (state.failure === 'run' && binary !== current) {
        throw new Error('fixture native failure')
      }

      return { stdout: 'codex-cli ' + versions.get(binary) + '\n' }
    },
  }

  return { options, state, calls, versions, program, current, bundled, file }
}

for (const edition of ['ordinary', 'standalone']) {
  test(
    edition + ' 安装忽略已有及包内旧版，从官方 latest 安装并校验后切换',
    async (context) => {
      const app = fixture(context)

      writeFileSync(
        join(app.options.workspace, 'release.json'),
        JSON.stringify({
          licenseMode: edition,
          updates: edition !== 'standalone',
        }),
      )

      app.program(app.bundled, '0.159.3')
      const result = await prepareCodexCli(app.options)
      const lookup = app.calls.find((call) => call.args.includes('view'))
      const install = app.calls.find((call) => call.args.includes('install'))

      assert.ok(lookup.args.includes('@openai/codex@latest'))

      assert.ok(lookup.args.includes('--registry=https://registry.npmjs.org'))

      assert.ok(install.args.includes('@openai/codex@0.170.0'))

      assert.ok(install.args.includes('--include=optional'))

      assert.ok(result.binary.includes(join('tools', 'cli-versions', 'codex')))

      assert.equal(result.version, app.state.latest)

      assert.equal(
        parseEnv(readFileSync(app.file, 'utf8')).CODEX_BIN,
        result.binary.replaceAll('\\', '/'),
      )

      assert.match(
        readFileSync(app.file, 'utf8'),
        new RegExp('^# preserve\\nAGENT_PORT=8787\\n'),
      )

      assert.equal(existsSync(app.current), true)
    },
  )
}

for (const source of ['current', 'bundled']) {
  test('仅在实际运行版本等于官方 latest 时复用：' + source, async (context) => {
    const app = fixture(context)
    const binary = app[source]

    app.program(binary, app.state.latest)
    const result = await prepareCodexCli(app.options)

    assert.equal(result.binary, binary)

    assert.ok(app.calls.some((call) => call.args.includes('view')))

    assert.equal(
      app.calls.some((call) => call.args.includes('install')),
      false,
    )
  })
}

for (const edition of ['ordinary', 'standalone']) {
  test(
    edition + ' EXE 离线安装校验并选中包内 Codex，不查询网络、不运行 npm',
    async (context) => {
      const app = fixture(context)

      app.program(app.bundled, app.state.latest)

      writeFileSync(
        join(app.options.workspace, 'runtime/windows-bootstrap.json'),
        JSON.stringify({ codexVersion: app.state.latest }),
      )
      const result = await prepareCodexCli({
        ...app.options,
        bundledOnly: true,
      })

      assert.deepEqual(result, {
        binary: app.bundled,
        version: app.state.latest,
      })

      assert.deepEqual(app.calls, [
        { binary: app.bundled, args: ['--version'] },
      ])

      assert.equal(
        parseEnv(readFileSync(app.file, 'utf8')).CODEX_BIN,
        app.bundled.replaceAll('\\', '/'),
      )
    },
  )
}

test(
  'Windows EXE 从快捷方式启动时直接使用包内 CLI，即使版本低于 npm 上的版本',
  { skip: process.platform !== 'win32' },
  async (context) => {
    const app = fixture(context)
    const version = '0.159.3'

    app.program(app.bundled, version)

    writeFileSync(
      join(app.options.workspace, 'runtime/windows-bootstrap.json'),
      JSON.stringify({ codexVersion: version }),
    )

    app.state.failure = 'network'

    assert.deepEqual(await prepareCodexCli(app.options), {
      binary: app.bundled,
      version,
    })

    assert.deepEqual(app.calls, [{ binary: app.bundled, args: ['--version'] }])

    assert.equal(
      parseEnv(readFileSync(app.file, 'utf8')).CODEX_BIN,
      app.bundled.replaceAll('\\', '/'),
    )
  },
)

for (const failure of ['missing', 'version', 'manifest']) {
  test(
    'EXE 包内程序异常阻止安装成功且保留旧配置：' + failure,
    async (context) => {
      const app = fixture(context)
      const before = readFileSync(app.file, 'utf8')

      if (failure !== 'missing') {
        app.program(app.bundled, '0.159.3')
      }

      mkdirSync(join(app.options.workspace, 'runtime'), { recursive: true })

      writeFileSync(
        join(app.options.workspace, 'runtime/windows-bootstrap.json'),
        JSON.stringify({
          codexVersion: failure === 'manifest' ? undefined : app.state.latest,
        }),
      )

      await assert.rejects(
        prepareCodexCli({ ...app.options, bundledOnly: true }),
      )

      assert.equal(readFileSync(app.file, 'utf8'), before)

      assert.equal(
        app.calls.some(
          (call) => call.args.includes('install') || call.args.includes('view'),
        ),
        false,
      )
    },
  )
}

for (const failure of ['network', 'install', 'missing', 'run', 'version']) {
  test('安装失败保留旧路径与其他配置：' + failure, async (context) => {
    const app = fixture(context)
    const before = readFileSync(app.file, 'utf8')

    app.state.failure = failure

    if (failure === 'version') {
      app.state.installed = '0.159.3'
    }

    await assert.rejects(prepareCodexCli(app.options))

    assert.equal(readFileSync(app.file, 'utf8'), before)
  })
}

test('拒绝非稳定版和异常版本，失败时不安装、不切换路径', async (context) => {
  const app = fixture(context)
  const before = readFileSync(app.file, 'utf8')

  for (const latest of ['0.170.0-beta', '../bad', null, {}, '']) {
    app.state.latest = latest

    await assert.rejects(
      prepareCodexCli(app.options),
      new RegExp('无法确认.*最新稳定版'),
    )
  }

  assert.equal(
    app.calls.some((call) => call.args.includes('install')),
    false,
  )

  assert.equal(readFileSync(app.file, 'utf8'), before)
})
