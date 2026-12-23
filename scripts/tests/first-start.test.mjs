import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep, delimiter } from 'node:path'
import {
  probeRunningAgent,
  saveProgramPath,
  programAvailable,
  verifyCliPrograms,
} from '../first-start-config.mjs'
import { WebSocketServer } from 'ws'
import { projectRoot } from '../../config/local.mjs'
import { saveWebPort } from '../web-port.mjs'

for (const edition of ['ordinary', 'standalone']) {
  for (const offline of [false, true]) {
    test(
      'Windows ' +
        edition +
        (offline ? ' EXE 使用包内 CLI' : ' 在线安装使用最新版') +
        '，已有旧版也重新准备',
      { skip: process.platform !== 'win32', timeout: 20000 },
      (context) => {
        const root = mkdtempSync(join(tmpdir(), 'coder-latest-setup-'))
        const workspace = join(root, 'CodeR 中文')
        const directory = join(root, 'private')
        const runtime = join(workspace, 'runtime/node')
        const scripts = join(workspace, 'scripts')
        const progress = join(root, 'progress.json')
        const actions = join(root, 'actions.jsonl')
        const lock = '{}'

        context.after(() => {
          assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

          rmSync(root, { recursive: true, force: true })
        })

        for (const path of [
          scripts,
          directory,
          join(runtime, 'node_modules/npm/bin'),
          join(workspace, 'node_modules/tsx/dist'),
        ]) {
          mkdirSync(path, { recursive: true })
        }

        copyFileSync(process.execPath, join(runtime, 'node.exe'))

        copyFileSync(
          join(projectRoot, 'scripts/first-start.ps1'),
          join(scripts, 'first-start.ps1'),
        )

        writeFileSync(
          join(scripts, 'setup-runtime.ps1'),
          `function Resolve-SetupDataDirectory { param([string]$Anchor) return $Anchor }
function Resolve-SetupNode { return $env:CODER_SETUP_NODE }
function Invoke-SetupProgram {
    param([string]$Program, [string[]]$Arguments)
    if ($Arguments[1] -ne 'ci') { throw 'Unexpected npm command in setup fixture' }
}
function Restore-SetupDependencies { }
`,
        )

        writeFileSync(join(workspace, 'package-lock.json'), lock)

        writeFileSync(
          join(workspace, 'release.json'),
          JSON.stringify({
            licenseMode: edition,
            updates: edition !== 'standalone',
          }),
        )

        writeFileSync(join(runtime, 'node_modules/npm/bin/npm-cli.js'), '')

        writeFileSync(
          join(workspace, 'node_modules/tsx/dist/loader.mjs'),
          'export {}',
        )

        writeFileSync(
          join(workspace, 'node_modules/.coder-dependencies.sha256'),
          createHash('sha256').update(lock).digest('hex').toUpperCase() +
            ':win32/' +
            process.arch +
            '/' +
            process.versions.node +
            ':' +
            workspace.toLowerCase(),
        )

        writeFileSync(
          join(workspace, 'runtime/windows-bootstrap.json'),
          JSON.stringify({
            lockSha256: createHash('sha256')
              .update(lock)
              .digest('hex')
              .toUpperCase(),
            runtime: 'win32/' + process.arch + '/' + process.versions.node,
          }),
        )

        writeFileSync(
          join(scripts, 'first-start-config.mjs'),
          `import { appendFileSync } from 'node:fs'
const action = process.argv[2]
appendFileSync(process.env.SETUP_TEST_ACTIONS, JSON.stringify(action) + '\\n')
console.log(JSON.stringify(action === 'inspect'
  ? { codex: true, deepseek: true, grok: true }
  : { directory: process.env.CODER_CONFIG_DIR, environment: {} }))
`,
        )
        const result = spawnSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            join(scripts, 'first-start.ps1'),
            '-SetupOnly',
            '-SkipDeepCode',
            '-ProgressFile',
            progress,
          ],
          {
            env: {
              ...process.env,
              CODER_CONFIG_DIR: directory,
              CODER_SETUP_NODE: join(runtime, 'node.exe'),
              CODER_WINDOWS_OFFLINE_INSTALL: offline ? '1' : '0',
              SETUP_TEST_ACTIONS: actions,
            },
            windowsHide: true,
            encoding: 'utf8',
            timeout: 15000,
          },
        )

        assert.ifError(result.error)

        assert.equal(result.status, 0, result.stdout + result.stderr)
        const called = readFileSync(actions, 'utf8')
          .trim()
          .split('\n')
          .map(JSON.parse)

        const expected = offline ? 'prepare-bundled-codex' : 'prepare-codex'

        assert.equal(called.filter((action) => action === expected).length, 1)

        assert.equal(
          called.includes(offline ? 'prepare-codex' : 'prepare-bundled-codex'),
          false,
        )

        assert.equal(called.includes('configure-bundled-codex'), false)

        assert.equal(
          JSON.parse(readFileSync(progress, 'utf8')).status,
          'completed',
        )
      },
    )
  }
}

test('CLI 安装校验实际运行版本命令，失败或无输出阻止通过', async () => {
  const programs = { codex: { binary: process.execPath, binaryArgs: [] } }
  const result = await verifyCliPrograms(programs, process.env)

  assert.match(result.versions.codex, new RegExp('^v\\d+\\.'))

  await assert.rejects(
    verifyCliPrograms(programs, {}, async () => ({ stdout: '' })),
    new RegExp('codex.*无法运行'),
  )

  await assert.rejects(
    verifyCliPrograms(programs, {}, async () => {
      throw new Error('native library missing')
    }),
    new RegExp('codex.*无法运行'),
  )
})

test(
  '安装未完成时首次启动在检测 Node 之前退出并提示重新运行安装器',
  { skip: process.platform !== 'win32' },
  (context) => {
    const root = mkdtempSync(join(tmpdir(), 'coder-locked-start-'))
    const workspace = join(root, 'workspace')
    const scripts = join(workspace, 'scripts')
    const directory = join(root, 'private')
    const progress = join(root, 'progress.json')

    context.after(() => {
      assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

      rmSync(root, { recursive: true, force: true })
    })

    mkdirSync(scripts, { recursive: true })

    writeFileSync(
      join(scripts, 'first-start.ps1'),
      readFileSync(join(projectRoot, 'scripts/first-start.ps1')),
    )

    writeFileSync(
      join(scripts, 'setup-runtime.ps1'),
      'function Resolve-SetupNode { throw "Must not resolve Node while installation is incomplete" }',
    )

    writeFileSync(join(workspace, '.coder-install.lock'), '{"pid":2147483646}')
    const result = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(scripts, 'first-start.ps1'),
        '-ProgressFile',
        progress,
        '-NoBrowser',
      ],
      {
        env: { ...process.env, CODER_CONFIG_DIR: directory },
        windowsHide: true,
        encoding: 'utf8',
        timeout: 10000,
      },
    )

    assert.ifError(result.error)

    assert.equal(result.status, 1)
    const state = JSON.parse(readFileSync(progress, 'utf8'))

    assert.equal(state.status, 'failed')

    assert.equal(state.step, -1, '失败发生在 Node 检测之前')

    assert.match(state.detail, new RegExp('程序安装尚未完成.*重新运行安装器'))

    assert.equal(state.directory, directory)
  },
)

test('首次安装识别 PATH 中已有的扩展名为空的 CLI，不将目录误当成程序', (context) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-program-check-'))
  const binary = join(root, 'codex')

  context.after(() => {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

    rmSync(root, { recursive: true, force: true })
  })

  writeFileSync(binary, 'fixture-only-program')
  const environment = { PATH: [join(root, 'missing'), root].join(delimiter) }

  assert.equal(programAvailable('codex', environment), true)

  assert.equal(programAvailable(binary, {}), true)

  assert.equal(programAvailable(root, {}), false)

  assert.equal(programAvailable('missing', environment), false)
})

test('首次初始化无需项目依赖，配置 CLI 路径保留其他配置和中文路径，本机连接地址不在 HTTP 查询中泄漏口令', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-first-start-'))
  const config = join(directory, 'private')
  const helper = join(projectRoot, 'scripts/first-start-config.mjs')
  const env = {
    ...process.env,
    CODER_CONFIG_DIR: config,
    AGENT_PORT: '8787',
    AGENT_TOKEN: 'isolated-token-only',
  }

  context.after(() => {
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))

    rmSync(directory, { recursive: true, force: true })
  })

  const initialized = JSON.parse(
    execFileSync(process.execPath, [helper, 'initialize'], {
      env,
      encoding: 'utf8',
    }),
  )

  assert.equal(initialized.directory, config)

  const file = join(config, 'agent.env')
  const binary = join(directory, '中文目录', 'codex.exe')

  mkdirSync(dirname(binary), { recursive: true })

  writeFileSync(binary, 'fixture-only-program')

  writeFileSync(
    file,
    '# preserve me\r\nSMTP_PASS="fixture-only-password"\r\nCODEX_BIN=old.exe\r\n',
  )

  saveProgramPath(file, 'CODEX_BIN', binary)

  const updated = readFileSync(file, 'utf8')

  assert.match(updated, new RegExp('SMTP_PASS="fixture-only-password"'))

  assert.match(updated, new RegExp('中文目录\\/codex.exe'))

  assert.throws(
    () => saveProgramPath(file, 'UNRELATED', binary),
    new RegExp('无效'),
  )

  const connection = JSON.parse(
    execFileSync(process.execPath, [helper, 'connection'], {
      env,
      encoding: 'utf8',
    }),
  )
  const address = new URL(connection.url)

  assert.equal(address.search, '')

  assert.equal(address.hostname, '127.0.0.1')

  assert.equal(connection.token, 'isolated-token-only')

  saveWebPort(9008, projectRoot, config)
  const movedConnection = JSON.parse(
    execFileSync(process.execPath, [helper, 'connection'], {
      env,
      encoding: 'utf8',
    }),
  )

  assert.equal(new URL(movedConnection.url).port, '9008')

  assert.equal(movedConnection.token, connection.token)

  assert.equal(new URL(movedConnection.url).hash, address.hash)

  const deepcodeRoot = join(
    config,
    'tools/clis/node_modules/@vegamo/deepcode-cli',
  )

  mkdirSync(deepcodeRoot, { recursive: true })

  writeFileSync(join(deepcodeRoot, 'cli.js'), 'export {}')

  writeFileSync(
    join(deepcodeRoot, 'package.json'),
    JSON.stringify({ bin: { deepcode: 'cli.js' } }),
  )

  const loader = new URL(
    '../../node_modules/tsx/dist/loader.mjs',
    import.meta.url,
  ).href
  const nativeCodex = join(
    config,
    process.platform === 'win32'
      ? 'tools/clis/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/codex/codex.exe'
      : 'tools/clis/node_modules/@openai/codex/vendor/test-platform/codex/codex',
  )

  mkdirSync(dirname(nativeCodex), { recursive: true })

  writeFileSync(nativeCodex, 'fixture-only-program')

  execFileSync(
    process.execPath,
    ['--import', loader, helper, 'configure-codex'],
    { env, encoding: 'utf8' },
  )

  execFileSync(
    process.execPath,
    ['--import', loader, helper, 'configure-deepseek'],
    { env, encoding: 'utf8' },
  )

  const state = JSON.parse(
    execFileSync(process.execPath, ['--import', loader, helper, 'inspect'], {
      env: { ...env, GROK_BIN: process.execPath },
      encoding: 'utf8',
    }),
  )

  assert.equal(state.deepseek, true)

  assert.equal(state.claude, undefined)

  assert.equal(state.gemini, undefined)

  assert.equal(state.grok, undefined)

  execFileSync(process.execPath, [helper, 'configure-installation', '1'], {
    env,
    encoding: 'utf8',
  })

  assert.equal(
    JSON.parse(readFileSync(join(config, 'installation.json'), 'utf8')).grok,
    undefined,
  )

  assert.match(
    readFileSync(join(config, 'agent.deepseek.env'), 'utf8'),
    new RegExp('DEEPCODE_BIN=.*cli\\.js'),
  )

  assert.equal(state.kimi, undefined)

  assert.equal(state.codex, true)

  assert.ok(
    readFileSync(file, 'utf8').includes(nativeCodex.replaceAll('\\', '/')),
  )
})

for (const mode of [
  'matching',
  'wrong-token',
  'wrong-directory',
  'timeout',
  'closed',
]) {
  test('复用已有代理检查：' + mode, async (context) => {
    const directory = mkdtempSync(join(tmpdir(), 'coder-agent-probe-'))
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })

    await new Promise((resolveReady) => server.once('listening', resolveReady))

    context.after(async () => {
      for (const client of server.clients) {
        client.terminate()
      }

      await new Promise((resolveClose) => server.close(resolveClose))

      assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))

      rmSync(directory, { recursive: true, force: true })
    })
    const actions = []

    server.on('connection', (socket) => {
      socket.on('message', (raw) => {
        const message = JSON.parse(raw.toString())

        actions.push(message.action)

        if (mode === 'timeout') {
          return
        }

        if (mode === 'closed') {
          socket.close()

          return
        }

        socket.send(
          JSON.stringify({
            ...message,
            type: 'response',
            error:
              mode === 'wrong-token'
                ? { message: 'fixture-only-rejected' }
                : undefined,
            payload:
              message.action === 'device.auth'
                ? { connected: true }
                : {
                    configurationDirectory:
                      mode === 'wrong-directory' ? tmpdir() : directory,
                  },
          }),
        )
      })
    })
    const request = probeRunningAgent({
      port: server.address().port,
      token: 'fixture-only-token',
      directory,
      timeout: 300,
    })

    if (mode === 'matching') {
      assert.deepEqual(await request, { running: true })

      assert.deepEqual(actions, ['device.auth', 'settings.status'])
    } else {
      await assert.rejects(
        request,
        new RegExp('未响应|不匹配|另一套配置|断开连接'),
      )

      assert.ok(
        actions.every((action) =>
          ['device.auth', 'settings.status'].includes(action),
        ),
      )
    }
  })
}

test('端口未监听时允许正常启动新代理', async () => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })

  await new Promise((resolveReady) => server.once('listening', resolveReady))

  const port = server.address().port

  await new Promise((resolveClose) => server.close(resolveClose))

  assert.deepEqual(
    await probeRunningAgent({
      port,
      token: 'fixture-only',
      directory: tmpdir(),
    }),
    { running: false },
  )
})
