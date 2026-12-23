import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
  utimesSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import {
  macEnvironment,
  runMacSetup,
  writeMacDesktopLauncher,
  startMacServices,
  acquireMacInstallation,
} from '../first-start-mac.mjs'
import { startInstaller } from '../installer-server.mjs'
import { readWebPort } from '../web-port.mjs'
import { pathToFileURL, fileURLToPath } from 'node:url'
import {
  protectJavaScript,
  rewriteReleaseImports,
} from '../prepare-release.mjs'

/** 使用真实文件和安装流程，仅替换 npm、CLI、网络及后台进程，不修改实际安装。
 * @param context 测试生命周期。
 * @param production 是否模拟正式包。
 */
function fixture(context, production = false) {
  const root = mkdtempSync(join(tmpdir(), 'coder-mac-setup-test-'))
  const workspace = join(root, "中文 CodeR's App")
  const directory = join(root, 'private')
  const desktop = join(root, 'Desktop')
  const nodePath = join(root, 'runtime/node')
  const progressFile = join(directory, 'setup/progress.json')
  const calls = []
  const state = {
    gitFailure: false,
    npmFailure: false,
    agentFailure: false,
    webFailure: false,
    occupiedPort: false,
    agentRunning: false,
    webRunning: false,
    codex: false,
    kimi: false,
    deepseek: false,
  }

  for (const name of [
    workspace,
    directory,
    desktop,
    dirname(progressFile),
    join(dirname(nodePath), 'node_modules/npm/bin'),
    join(workspace, 'scripts/assets'),
  ]) {
    mkdirSync(name, { recursive: true })
  }

  writeFileSync(
    join(dirname(nodePath), 'node_modules/npm/bin/npm-cli.js'),
    'fixture-only',
  )

  writeFileSync(join(workspace, 'package-lock.json'), '{}')

  writeFileSync(
    join(workspace, 'scripts/assets/coder-logo.icns'),
    'fixture-icon',
  )

  if (production) {
    writeFileSync(join(workspace, 'release.json'), '{"id":"fixture-release"}')
  }

  context.after(() => {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

    rmSync(root, { recursive: true, force: true })
  })

  const options = {
    workspace,
    directory,
    desktop,
    nodePath,
    args: [],
    environment: { PATH: '/usr/bin:/bin' },
    wait: async () => {},
    execute: async (program, args, settings) => {
      assert.equal(settings.env.CODER_CONFIG_DIR, directory)

      if (program === 'git') {
        if (state.gitFailure) {
          throw new Error('fixture missing Git')
        }

        return { stdout: 'git version fixture' }
      }

      if (program === 'brew') {
        throw Object.assign(new Error('fixture Homebrew missing'), {
          code: 'ENOENT',
        })
      }

      const index = args.findIndex((value) =>
        value.endsWith('first-start-config.mjs'),
      )
      const action = args[index + 1]

      calls.push({ action, args })

      if (action === 'prepare-codex') {
        state.codex = true
      }

      if (action === 'connection') {
        return {
          stdout: JSON.stringify({ port: 8787, token: 'fixture-only-token' }),
        }
      }

      if (
        action.startsWith('configure-') &&
        action !== 'configure-installation'
      ) {
        state[action.slice('configure-'.length)] = true
      }

      return {
        stdout: JSON.stringify(action === 'inspect' ? state : { directory }),
      }
    },
    spawn: (program, args, settings) => {
      assert.equal(program, nodePath)

      assert.equal(settings.env.CODER_CONFIG_DIR, directory)

      assert.ok(settings.env.PATH.includes('/opt/homebrew/bin'))
      const child = Object.assign(new EventEmitter(), {
        exitCode: null,
        unref: () => {},
      })

      calls.push({ action: settings.detached ? 'background' : 'npm', args })

      if (!settings.detached) {
        if (args.includes('ci') && !state.npmFailure) {
          for (const name of [
            'node_modules/tsx/dist/loader.mjs',
            'node_modules/@dcloudio/vite-plugin-uni/bin/uni.js',
          ]) {
            const file = join(workspace, name)

            mkdirSync(dirname(file), { recursive: true })

            writeFileSync(file, 'fixture-only')
          }
        }

        queueMicrotask(() => child.emit('exit', state.npmFailure ? 1 : 0))
      } else if (
        args.some(
          (value) => value.endsWith('main.ts') || value.endsWith('main.mjs'),
        )
      ) {
        state.agentRunning = !state.agentFailure

        if (state.agentFailure) {
          queueMicrotask(() =>
            child.emit('error', new Error('fixture spawn denied')),
          )
        }
      } else {
        state.webRunning = !state.webFailure

        if (state.webFailure) {
          child.exitCode = 2
        }
      }

      return child
    },
    portAvailable: async () => true,
    probeAgent: async () => ({ running: state.agentRunning }),
    startWeb: async () => {
      calls.push({ action: 'release-web' })

      if (state.occupiedPort) {
        throw new Error('端口属于其他 CodeR 安装目录或版本：9006')
      }

      state.webRunning = true
    },
    fetch: async () => {
      if (state.occupiedPort) {
        return new Response('{"name":"other-application"}')
      }

      if (!state.webRunning) {
        throw new Error('fixture connection refused')
      }

      return new Response(
        '{"name":"mobile","dependencies":{"@coder/protocol":"fixture"}}',
      )
    },
  }

  return {
    options,
    calls,
    state,
    progressFile,
    root,
    workspace,
    directory,
    desktop,
  }
}

test('Mac Finder 环境包含包内 Node、两种 Homebrew 路径和用户命令目录，保留原有环境', () => {
  const result = macEnvironment(
    { PATH: '/usr/bin:/bin:/usr/bin', KEEP: 'fixture' },
    '/package/runtime/node',
    '/Users/test',
  )
  const paths = result.PATH.split(':')

  assert.equal(paths[0], '/package/runtime')

  assert.equal(result.KEEP, 'fixture')

  assert.equal(new Set(paths).size, paths.length)

  for (const path of [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/Users/test/.local/bin',
    '/usr/bin',
    '/bin',
  ]) {
    assert.ok(paths.includes(path), path)
  }
})

test('Mac 开机入口只启动已安装服务，不安装依赖、不打开桌面，重复调用复用服务', async (context) => {
  const app = fixture(context)
  const cli = join(
    app.workspace,
    'node_modules/@dcloudio/vite-plugin-uni/bin/uni.js',
  )

  mkdirSync(dirname(cli), { recursive: true })

  writeFileSync(cli, 'fixture-only')

  assert.deepEqual(await startMacServices(app.options), { ready: true })

  assert.equal(app.state.agentRunning, true)

  assert.equal(app.state.webRunning, true)

  assert.equal(existsSync(join(app.desktop, 'CodeR.app')), false)

  assert.equal(
    app.calls.some((call) => call.action === 'npm'),
    false,
  )

  assert.equal(
    existsSync(join(app.directory, 'setup/mac-services.lock')),
    false,
  )

  app.calls.length = 0

  await startMacServices(app.options)

  assert.equal(
    app.calls.some((call) => call.action === 'background'),
    false,
  )
  const release = acquireMacInstallation(app.directory, 'mac-services.lock')

  try {
    await assert.rejects(
      startMacServices(app.options),
      new RegExp('另一个服务启动流程'),
    )
  } finally {
    release()
  }
})

test('Mac 同时启用系统服务和桌面入口时等待共享锁，重启遗留锁不误判正在启动', async (context) => {
  const app = fixture(context)
  const release = acquireMacInstallation(app.directory, 'mac-services.lock')
  let waited = false

  app.options.wait = async () => {
    waited = true

    app.state.agentRunning = true

    app.state.webRunning = true

    release()
  }

  await startMacServices(app.options)

  assert.equal(waited, true)

  assert.equal(
    app.calls.some((call) => call.action === 'background'),
    false,
  )
  const file = join(app.directory, 'setup/mac-services.lock')

  writeFileSync(file, String(process.pid))

  utimesSync(file, new Date(1000), new Date(1000))
  const recovered = acquireMacInstallation(app.directory, 'mac-services.lock')

  recovered()

  assert.equal(existsSync(file), false)
})

for (const production of [false, true]) {
  test(`Mac ${production ? '正式包' : '源码包'}完整安装、重复启动和可选 CLI 选择`, async (context) => {
    const app = fixture(context, production)

    app.options.args = ['--without-deepcode']

    await runMacSetup(app.progressFile, app.options)

    assert.equal(JSON.parse(readFileSync(app.progressFile)).status, 'completed')

    assert.equal(app.state.codex, true)

    assert.equal(app.state.kimi, false)

    assert.equal(app.state.deepseek, false)

    assert.equal(app.state.agentRunning, true)

    assert.equal(app.state.webRunning, true)

    assert.equal(
      existsSync(join(app.desktop, 'CodeR.app/Contents/MacOS/CodeR')),
      true,
    )
    const dependencyInstall = app.calls.find(
      (call) => call.action === 'npm' && call.args.includes('ci'),
    )

    assert.ok(
      dependencyInstall.args.includes(
        production ? '--omit=dev' : '--include=dev',
      ),
    )

    assert.ok(app.calls.some((call) => call.action === 'prepare-codex'))

    assert.equal(
      app.calls.some((call) =>
        (call.args || []).some((arg) =>
          new RegExp('moonshot|anthropic|gemini').test(arg),
        ),
      ),
      false,
    )

    assert.equal(
      app.calls.some((call) =>
        (call.args || []).some((arg) => arg.startsWith('@vegamo/deepcode-cli')),
      ),
      false,
    )

    app.calls.length = 0

    await runMacSetup(app.progressFile, app.options)

    assert.equal(
      app.calls.some((call) => ['npm', 'background'].includes(call.action)),
      false,
    )

    assert.equal(
      existsSync(join(app.directory, 'setup/mac-install.lock')),
      false,
    )
  })
}

test('Mac 安装程序经正式包路径转换及混淆后仍可完成安装', async (context) => {
  const app = fixture(context, true)
  const output = join(app.root, 'protected')
  const source = new URL('../first-start-mac.mjs', import.meta.url)

  mkdirSync(join(output, 'scripts'), { recursive: true })

  mkdirSync(join(output, 'config'))

  writeFileSync(
    join(output, 'config/local.mjs'),
    'export const projectRoot = "fixture-unused"; export function privateConfigDirectory() { throw new Error("Unexpected default directory"); }',
  )

  writeFileSync(
    join(output, 'scripts/first-start-config.mjs'),
    'export function probeRunningAgent() { throw new Error("Unexpected real probe"); }',
  )

  writeFileSync(
    join(output, 'scripts/start-release-web.mjs'),
    'export function ensureReleaseWeb() { throw new Error("Unexpected real web service"); }',
  )

  writeFileSync(
    join(output, 'scripts/installation-guard.mjs'),
    readFileSync(new URL('../installation-guard.mjs', import.meta.url)),
  )
  const compiled = await protectJavaScript(
    rewriteReleaseImports(readFileSync(source, 'utf8'), fileURLToPath(source)),
  )
  const entry = join(output, 'scripts/first-start-mac.mjs')

  writeFileSync(
    join(output, 'scripts/web-port.mjs'),
    readFileSync(new URL('../web-port.mjs', import.meta.url)),
  )

  writeFileSync(
    join(output, 'scripts/mac-offline-dependencies.mjs'),
    readFileSync(new URL('../mac-offline-dependencies.mjs', import.meta.url)),
  )

  writeFileSync(
    join(output, 'scripts/platform-runtime.mjs'),
    readFileSync(new URL('../platform-runtime.mjs', import.meta.url)),
  )

  writeFileSync(entry, compiled)
  const protectedModule = await import(pathToFileURL(entry).href)

  await protectedModule.runMacSetup(app.progressFile, app.options)

  assert.equal(JSON.parse(readFileSync(app.progressFile)).status, 'completed')

  assert.equal(app.state.deepseek, false)

  assert.equal(
    existsSync(join(app.desktop, 'CodeR.app/Contents/MacOS/CodeR')),
    true,
  )

  const failed = spawnSync(process.execPath, [entry, app.progressFile], {
    cwd: app.root,
    encoding: 'utf8',
  })

  assert.equal(failed.status, 1)

  assert.equal(failed.stderr.trim(), 'Unexpected default directory')
})

test('Mac 源码包跳过连续占用的端口，保存实际地址供后续启动复用', async (context) => {
  const app = fixture(context)
  const fetchOriginal = app.options.fetch

  app.options.fetch = async (address) => {
    if (Number(new URL(address).port) < 9008) {
      return new Response('{"name":"other-application"}')
    }

    return fetchOriginal(address)
  }

  await runMacSetup(app.progressFile, app.options)

  assert.equal(JSON.parse(readFileSync(app.progressFile)).status, 'completed')

  assert.equal(readWebPort(app.workspace, app.directory), 9008)

  assert.ok(
    app.calls.some(
      (call) => call.action === 'background' && call.args.includes('9008'),
    ),
  )
  const starts = app.calls.filter((call) => call.action === 'background').length

  await startMacServices(app.options)

  assert.equal(
    app.calls.filter((call) => call.action === 'background').length,
    starts,
  )
})

for (const failure of [
  'npmFailure',
  'agentFailure',
  'webFailure',
  'occupiedPort',
]) {
  test(
    'Mac 安装异常不伪报成功，释放安装锁后可重试：' + failure,
    async (context) => {
      const app = fixture(context)

      app.state[failure] = true

      await assert.rejects(runMacSetup(app.progressFile, app.options))
      const progress = JSON.parse(readFileSync(app.progressFile))

      assert.equal(progress.status, 'failed')

      assert.equal(existsSync(join(app.desktop, 'CodeR.app')), false)

      assert.equal(
        existsSync(join(app.directory, 'setup/mac-install.lock')),
        false,
      )

      if (failure === 'npmFailure') {
        assert.match(progress.detail, new RegExp('npm ci.*退出码 1'))
      } else if (failure === 'agentFailure') {
        assert.match(
          progress.detail,
          new RegExp('fixture spawn denied.*agent\\.log'),
        )
      }

      app.state[failure] = false

      await runMacSetup(app.progressFile, app.options)

      assert.equal(
        JSON.parse(readFileSync(app.progressFile)).status,
        'completed',
      )
    },
  )
}

test('Mac 桌面同名的其他应用不会被安装器覆盖', (context) => {
  const app = fixture(context)
  const file = join(app.desktop, 'CodeR.app/Contents/Info.plist')

  mkdirSync(dirname(file), { recursive: true })

  writeFileSync(file, '<string>other.application</string>')

  assert.throws(
    () => writeMacDesktopLauncher(app.workspace, app.desktop),
    new RegExp('未覆盖'),
  )

  assert.equal(readFileSync(file, 'utf8'), '<string>other.application</string>')
})

test('Mac 安装页读取真实的代理、源码网页和正式网页日志', async (context) => {
  const app = fixture(context)

  mkdirSync(join(app.directory, 'logs'))

  for (const name of ['installer-bootstrap', 'agent', 'web', 'release-web']) {
    writeFileSync(
      join(app.directory, 'logs', name + '.log'),
      name + ' fixture diagnostic',
    )
  }
  const installer = await startInstaller({
    directory: app.directory,
    platform: 'darwin',
    openBrowser: false,
  })

  context.after(() => {
    installer.server.closeAllConnections()

    installer.server.close()
  })

  const value = await fetch(installer.origin + '/logs', {
    headers: { 'X-CodeR-Setup': installer.token },
  }).then((response) => response.json())
  const content = value.logs.map((log) => log.content).join('\n')

  for (const name of ['installer-bootstrap', 'agent', 'web', 'release-web']) {
    assert.ok(content.includes(name + ' fixture diagnostic'), name)
  }
})

test('Mac 源码包遇到非 HTTP 端口占用时继续尝试下一端口', async (context) => {
  const app = fixture(context)

  app.options.portAvailable = async (port) => port >= 9007

  await runMacSetup(app.progressFile, app.options)

  assert.equal(readWebPort(app.workspace, app.directory), 9007)

  assert.ok(
    app.calls.some(
      (call) => call.action === 'background' && call.args.includes('9007'),
    ),
  )
})

test('Mac 网页端口在检查后被抢占，启动退出后自动递增端口，不误报安装失败', async (context) => {
  const app = fixture(context)
  const originalSpawn = app.options.spawn
  let claimed = false

  app.options.portAvailable = async (port) => port !== 9006 || !claimed

  app.options.spawn = (program, args, settings) => {
    if (args.includes('--port') && args.includes('9006')) {
      claimed = true

      app.state.webFailure = true
      const child = originalSpawn(program, args, settings)

      app.state.webFailure = false

      return child
    }

    return originalSpawn(program, args, settings)
  }

  await runMacSetup(app.progressFile, app.options)

  assert.equal(JSON.parse(readFileSync(app.progressFile)).status, 'completed')

  assert.equal(readWebPort(app.workspace, app.directory), 9007)

  assert.equal(app.state.webRunning, true)

  for (const port of ['9006', '9007']) {
    assert.ok(
      app.calls.some(
        (call) => call.action === 'background' && call.args.includes(port),
      ),
    )
  }
})

for (const legacyGit of [false, true]) {
  test(
    'Mac 无 Git 仍可完成安装和重启，忽略旧包 Git：' + legacyGit,
    async (context) => {
      const app = fixture(context)
      const command = app.options.execute
      const spawn = app.options.spawn

      if (legacyGit) {
        mkdirSync(join(app.workspace, 'runtime/git'), { recursive: true })

        writeFileSync(
          join(app.workspace, 'runtime/git/manifest.json'),
          'corrupt legacy Git',
        )

        mkdirSync(join(app.directory, 'tools/git'), { recursive: true })

        writeFileSync(
          join(app.directory, 'tools/git/current-darwin-arm64.json'),
          'corrupt legacy marker',
        )
      }

      app.options.execute = (program, args, settings) => {
        assert.doesNotMatch(
          program,
          new RegExp('(?:^|[\\\\/])(?:git|brew|yum)(?:\\.exe)?$', 'i'),
        )

        assert.notEqual(args[0], '-xzf')

        return command(program, args, settings)
      }

      app.options.spawn = (program, args, settings) => {
        assert.doesNotMatch(settings.env.PATH, new RegExp('tools[\\\\/]git'))

        return spawn(program, args, settings)
      }

      await runMacSetup(app.progressFile, app.options)

      const install = app.calls.find(
        (call) => call.action === 'npm' && call.args.includes('install'),
      )

      assert.equal(install, undefined)

      assert.ok(app.calls.some((call) => call.action === 'prepare-codex'))

      assert.equal(
        JSON.parse(readFileSync(app.progressFile)).status,
        'completed',
      )

      await startMacServices(app.options)
    },
  )
}
