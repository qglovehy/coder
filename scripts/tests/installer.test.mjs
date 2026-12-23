import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter, once } from 'node:events'
import { spawn } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { runInNewContext } from 'node:vm'
import {
  desktopMode,
  openDesktopWindow as launchWindow,
  openWorkspaceTarget,
  windowArguments,
} from '../desktop-mode.mjs'
import { startInstaller } from '../installer-server.mjs'
import { bundleNodeRuntime } from '../prepare-delivery.mjs'
import { writeMacDesktopLauncher } from '../first-start-mac.mjs'

/** 创建仅用于当前测试的独立目录并在结束时校验清理边界。
 * @param context Node 测试生命周期。
 */
function fixture(context) {
  const directory = mkdtempSync(join(tmpdir(), 'coder-installer-test-'))

  context.after(() => {
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))

    rmSync(directory, { recursive: true, force: true })
  })

  return directory
}

test('查看日志鉴权后直接返回安装与服务日志的有界末尾，不打开系统目录或暴露私有配置', async (context) => {
  const directory = fixture(context)
  const opened = []
  const app = await startInstaller({
    directory,
    openBrowser: false,
    openTarget: async (target) => opened.push(target),
  })

  context.after(() => {
    app.server.closeAllConnections()

    app.server.close()
  })

  mkdirSync(join(directory, 'logs'))

  writeFileSync(join(directory, 'agent.env'), 'PRIVATE_CONFIG_SECRET')

  writeFileSync(join(app.progressFile, '..', 'setup.log'), '安装失败')

  writeFileSync(
    join(directory, 'logs/web-service-startup.log'),
    'x'.repeat(20000) + '\n9006 被其他应用占用',
  )

  assert.equal((await fetch(app.origin + '/logs')).status, 403)

  const headers = { 'X-CodeR-Setup': app.token }

  assert.equal(
    (
      await fetch(app.origin + '/logs', {
        headers: { ...headers, Origin: 'https://unrelated.example' },
      })
    ).status,
    403,
  )
  const response = await fetch(app.origin + '/logs?path=../agent.env', {
    headers,
  })
  const result = await response.json()

  assert.equal(response.headers.get('cache-control'), 'no-store')

  assert.equal(result.logs.length, 4)

  assert.equal(result.logs[0].content, '安装失败')

  assert.equal(result.logs[1].content, '暂无日志。')

  assert.match(result.logs[2].content, new RegExp('9006 被其他应用占用$'))

  assert.ok(result.logs[2].content.length <= 16384)

  assert.ok(!JSON.stringify(result).includes('PRIVATE_CONFIG_SECRET'))

  assert.deepEqual(opened, [])
})

test('安装器只准备 Codex，不传递其他 CLI 的安装选项，重复请求只启动一次', async (context) => {
  const directory = fixture(context)
  const worker = new EventEmitter()
  const commands = []
  const app = await startInstaller({
    directory,
    openBrowser: false,
    spawnWorker: (program, args) => {
      commands.push({ program, args })

      return worker
    },
  })

  context.after(() => {
    app.server.closeAllConnections()

    app.server.close()
  })
  const headers = { 'X-CodeR-Setup': app.token }

  await fetch(
    app.origin + '/start?withKimi=0&withDeepCode=0&withClaude=0&withGemini=1',
    { method: 'POST', headers },
  )
  const args = commands[0].args

  assert.equal(
    args.some((arg) => new RegExp('DeepCode|deepcode').test(arg)),
    false,
  )

  assert.equal(
    args.includes(
      process.platform === 'win32' ? '-SkipGemini' : '--without-gemini',
    ),
    false,
  )

  await fetch(app.origin + '/start?withClaude=1&withGemini=0', {
    method: 'POST',
    headers,
  })
  const state = await (await fetch(app.origin + '/state', { headers })).json()

  assert.equal(state.withClaude, undefined)

  assert.equal(state.withGemini, undefined)

  assert.equal(commands.length, 1)
})

for (const withKimi of [false, true]) {
  test(`桌面快捷方式先显示加载页，后台启动${withKimi ? ' Codex 和 Kimi' : ' Codex'}，同页进入工作台后退出启动服务`, async (context) => {
    const directory = fixture(context)
    const opened = []
    const commands = []
    const worker = new EventEmitter()
    const url = 'http://127.0.0.1:9006/#/workspace?fixture-only'

    writeFileSync(
      join(directory, 'installation.json'),
      JSON.stringify({ kimi: withKimi }),
    )
    const app = await startInstaller({
      directory,
      autoStart: true,
      openTarget: async (target) => opened.push(target),
      readConnection: async () => ({ url }),
      spawnWorker: (command, args) => {
        commands.push([command, ...args])

        return worker
      },
    })

    context.after(() => {
      app.server.closeAllConnections()

      app.server.close()
    })

    assert.equal(commands.length, 1)

    assert.deepEqual(opened, [app.origin + '/loading#' + app.token])

    assert.match(
      await fetch(app.origin + '/loading').then((response) => response.text()),
      new RegExp('正在启动工作台'),
    )

    assert.equal(
      (
        await fetch(app.origin + '/state', {
          headers: { 'X-CodeR-Setup': app.token },
        }).then((response) => response.json())
      ).workerRunning,
      true,
    )

    assert.equal(
      commands[0].includes(
        process.platform === 'win32' ? '-SkipKimi' : '--without-kimi',
      ),
      false,
    )

    if (process.platform === 'win32') {
      assert.ok(commands[0].includes('-NoBrowser'))
    }

    writeFileSync(
      app.progressFile,
      JSON.stringify({ status: 'completed', step: 6 }),
    )

    worker.emit('exit', 0)

    assert.equal(app.server.listening, true)
    const closed = once(app.server, 'close')
    const response = await fetch(app.origin + '/open', {
      method: 'POST',
      headers: { 'X-CodeR-Setup': app.token },
    })

    assert.deepEqual(await response.json(), { url })

    await closed

    assert.deepEqual(opened, [app.origin + '/loading#' + app.token])

    assert.equal(app.server.listening, false)
  })
}

test('默认浏览器无法打开加载页时报告启动错误并关闭临时服务', async (context) => {
  const worker = new EventEmitter()
  let target

  await assert.rejects(
    startInstaller({
      directory: fixture(context),
      autoStart: true,
      spawnWorker: () => worker,
      openTarget: async (url) => {
        target = url

        throw new Error('fixture browser failure')
      },
    }),
    new RegExp('fixture browser failure'),
  )

  worker.emit('exit', 1)

  await assert.rejects(fetch(new URL('/loading', target)))
})

for (const scenario of [
  'exit-failure',
  'spawn-failure',
  'spawn-error',
  'connection-failure',
]) {
  test(
    '桌面加载页不会重复打开浏览器，异常时保留可重试的启动服务：' + scenario,
    async (context) => {
      const directory = fixture(context)
      const opened = []
      const worker = new EventEmitter()
      const url = 'http://127.0.0.1:9006/#/workspace'
      const app = await startInstaller({
        directory,
        autoStart: true,
        openTarget: async (target) => {
          opened.push(target)
        },
        readConnection: async () => {
          if (scenario === 'connection-failure') {
            throw new Error('fixture connection failure')
          }

          return { url }
        },
        spawnWorker: () => {
          if (scenario === 'spawn-failure') {
            throw new Error('fixture spawn failure')
          }

          return worker
        },
      })

      context.after(() => {
        app.server.closeAllConnections()

        app.server.close()
      })

      if (scenario !== 'spawn-failure') {
        assert.deepEqual(opened, [app.origin + '/loading#' + app.token])

        if (scenario === 'connection-failure') {
          writeFileSync(
            app.progressFile,
            JSON.stringify({ status: 'completed', step: 6 }),
          )
        } else if (scenario === 'waiting-git') {
          writeFileSync(
            app.progressFile,
            JSON.stringify({ status: 'waiting-git', step: 1 }),
          )
        }

        if (scenario === 'spawn-error') {
          worker.emit('error', new Error('fixture asynchronous spawn failure'))
        } else {
          worker.emit('exit', scenario === 'exit-failure' ? 1 : 0)
        }

        await new Promise((resolveReady) => setImmediate(resolveReady))
      }

      assert.deepEqual(opened, [app.origin + '/loading#' + app.token])
      const state = await fetch(app.origin + '/state', {
        headers: { 'X-CodeR-Setup': app.token },
      }).then((response) => response.json())

      assert.equal(
        state.status,
        scenario === 'waiting-git'
          ? 'waiting-git'
          : scenario === 'connection-failure'
            ? 'completed'
            : 'failed',
      )

      if (scenario === 'connection-failure') {
        assert.equal(
          (
            await fetch(app.origin + '/open', {
              method: 'POST',
              headers: { 'X-CodeR-Setup': app.token },
            })
          ).status,
          500,
        )
      }

      assert.equal(app.server.listening, true)
    },
  )
}

test('普通双击先打开安装页，页面获授权后自动安装，完成后读取工作台地址', async (context) => {
  const directory = fixture(context)
  const opened = []
  let starts = 0
  const app = await startInstaller({
    directory,
    openTarget: async (target) => opened.push(target),
    readConnection: async () => ({ url: 'http://127.0.0.1:9006/#/' }),
    spawnWorker: () => {
      starts++

      return new EventEmitter()
    },
  })

  context.after(() => {
    app.server.closeAllConnections()

    app.server.close()
  })

  assert.equal(starts, 0)

  assert.deepEqual(opened, [app.origin + '/#' + app.token])
  const headers = { 'X-CodeR-Setup': app.token }
  const state = await fetch(app.origin + '/state', { headers }).then(
    (response) => response.json(),
  )

  assert.equal(state.status, 'ready')

  assert.equal(state.autoStart, true)

  await fetch(app.origin + '/start', { method: 'POST', headers })

  await fetch(app.origin + '/start', { method: 'POST', headers })

  assert.equal(starts, 1)

  writeFileSync(
    app.progressFile,
    JSON.stringify({ status: 'completed', step: 6 }),
  )
  const response = await fetch(app.origin + '/open', {
    method: 'POST',
    headers: { 'X-CodeR-Setup': app.token },
  })

  assert.deepEqual(await response.json(), { url: 'http://127.0.0.1:9006/#/' })

  assert.equal(app.server.listening, true)
})

test('后台准备超过五分钟后出现异常，安装页仍保持可用供重试', async (context) => {
  context.mock.timers.enable({ apis: ['Date', 'setInterval'] })
  const directory = fixture(context)
  const worker = new EventEmitter()
  const opened = []
  const app = await startInstaller({
    directory,
    autoStart: true,
    spawnWorker: () => worker,
    openTarget: async (target) => opened.push(target),
  })

  context.after(() => {
    app.server.closeAllConnections()

    app.server.close()
  })

  context.mock.timers.tick(6 * 60 * 1000)

  assert.equal(app.server.listening, true)

  worker.emit('exit', 1)

  await new Promise((resolveReady) => setImmediate(resolveReady))

  context.mock.timers.tick(30000)

  assert.deepEqual(opened, [app.origin + '/loading#' + app.token])

  assert.equal(app.server.listening, true)
})

test('安装进程启动异常后可以重试，旧进程退出不覆盖新安装，非零退出不误报完成', async (context) => {
  const directory = fixture(context)
  const children = []
  let failSpawn = true
  const app = await startInstaller({
    directory,
    openBrowser: false,
    spawnWorker: () => {
      if (failSpawn) {
        failSpawn = false

        throw new Error('fixture spawn failure')
      }
      const worker = new EventEmitter()

      children.push(worker)

      return worker
    },
  })

  context.after(() => {
    app.server.closeAllConnections()

    app.server.close()
  })
  const api = (path, method = 'GET') =>
    fetch(app.origin + path, {
      method,
      headers: { 'X-CodeR-Setup': app.token },
    })
  const state = () => api('/state').then((response) => response.json())

  assert.equal((await api('/start', 'POST')).status, 500)

  assert.equal((await state()).status, 'failed')

  await api('/start', 'POST')

  children[0].emit('error', new Error('fixture asynchronous error'))

  assert.equal((await state()).status, 'failed')

  await api('/start', 'POST')

  children[0].emit('exit', 1)

  assert.equal((await state()).status, 'running')

  writeFileSync(
    app.progressFile,
    JSON.stringify({ status: 'completed', step: 6 }),
  )

  children[1].emit('exit', 1)

  assert.equal((await state()).status, 'failed')

  await api('/start', 'POST')

  writeFileSync(
    app.progressFile,
    JSON.stringify({ status: 'completed', step: 6 }),
  )

  children[2].emit('exit', 0)

  assert.equal((await state()).status, 'completed')
})

test(
  '从 Node 启动 Windows PowerShell 时隔离 PowerShell 7 模块目录，内置校验命令仍可执行',
  { skip: process.platform !== 'win32' },
  async (context) => {
    const directory = fixture(context)
    const inherited = process.env.PSModulePath

    process.env.PSModulePath = join(directory, 'PowerShell7Modules')

    context.after(() => {
      if (inherited === undefined) {
        delete process.env.PSModulePath
      } else {
        process.env.PSModulePath = inherited
      }
    })
    let worker
    const app = await startInstaller({
      directory,
      openBrowser: false,
      spawnWorker: (command, args, options) => {
        assert.equal(
          Object.keys(options.env).some(
            (key) => key.toUpperCase() === 'PSMODULEPATH',
          ),
          false,
        )
        const script = `$ErrorActionPreference = 'Stop'
$hash = Get-FileHash -LiteralPath (Join-Path $PSHOME 'powershell.exe') -Algorithm SHA256
if (-not $hash.Hash) { throw 'Built-in hash command failed.' }
[IO.File]::WriteAllText($env:CODER_TEST_PROGRESS, '{"status":"completed","step":6}', (New-Object Text.UTF8Encoding($false)))`

        worker = spawn(
          command,
          [
            '-NoProfile',
            '-EncodedCommand',
            Buffer.from(script, 'utf16le').toString('base64'),
          ],
          {
            ...options,
            env: {
              ...options.env,
              CODER_TEST_PROGRESS: args[args.indexOf('-ProgressFile') + 1],
            },
          },
        )

        return worker
      },
    })

    context.after(() => {
      app.server.closeAllConnections()

      app.server.close()
    })

    await fetch(app.origin + '/start', {
      method: 'POST',
      headers: { 'X-CodeR-Setup': app.token },
    })

    assert.deepEqual(await once(worker, 'exit'), [0, null])

    assert.equal(
      JSON.parse(readFileSync(app.progressFile, 'utf8')).status,
      'completed',
    )
  },
)

test('包内 Node 只包含指定运行环境及 npm，排除全局 CLI 和个人 npm 配置', (context) => {
  const root = fixture(context)
  const runtime = join(root, 'runtime-source')
  const destination = join(root, 'delivery/runtime/node')

  mkdirSync(join(runtime, 'node_modules/npm/bin'), { recursive: true })

  mkdirSync(join(runtime, 'node_modules/private-global-cli'), {
    recursive: true,
  })

  writeFileSync(join(runtime, 'node.exe'), 'fixture-only-runtime')

  writeFileSync(
    join(runtime, 'node_modules/npm/bin/npm-cli.js'),
    'fixture-only-npm',
  )

  writeFileSync(join(runtime, 'node_modules/npm/.npmrc'), 'fixture-only-secret')

  writeFileSync(
    join(runtime, 'node_modules/private-global-cli/private.json'),
    'fixture-only-data',
  )

  bundleNodeRuntime(destination, runtime)

  assert.equal(
    readFileSync(join(destination, 'node.exe'), 'utf8'),
    'fixture-only-runtime',
  )

  assert.ok(existsSync(join(destination, 'node_modules/npm/bin/npm-cli.js')))

  assert.equal(existsSync(join(destination, 'node_modules/npm/.npmrc')), false)

  assert.equal(
    existsSync(join(destination, 'node_modules/private-global-cli')),
    false,
  )

  assert.throws(
    () => bundleNodeRuntime(destination, runtime),
    new RegExp('覆盖'),
  )
})

test('Mac 桌面应用的启动器保留含空格与单引号的项目路径', (context) => {
  const directory = fixture(context)
  const workspace = join(directory, "My CodeR's Project")
  const icon = readFileSync(
    new URL('../assets/coder-logo.icns', import.meta.url),
  )

  mkdirSync(join(workspace, 'scripts/assets'), { recursive: true })

  writeFileSync(join(workspace, 'scripts/assets/coder-logo.icns'), icon)

  writeMacDesktopLauncher(workspace, directory)

  const launcher = readFileSync(
    join(directory, 'CodeR.app/Contents/MacOS/CodeR'),
    'utf8',
  )

  assert.ok(launcher.includes("'\"'\"'"))

  assert.match(launcher, new RegExp('Start-CodeR\\.command.*--open'))

  assert.match(
    readFileSync(join(directory, 'CodeR.app/Contents/Info.plist'), 'utf8'),
    new RegExp(
      '<key>CFBundleIconFile<\\/key><string>coder-logo.icns<\\/string>',
    ),
  )

  assert.deepEqual(
    readFileSync(
      join(directory, 'CodeR.app/Contents/Resources/coder-logo.icns'),
    ),
    icon,
  )

  writeFileSync(
    join(directory, 'CodeR.app/Contents/Resources/coder-logo.icns'),
    'old-icon',
  )

  writeMacDesktopLauncher(workspace, directory)

  assert.deepEqual(
    readFileSync(
      join(directory, 'CodeR.app/Contents/Resources/coder-logo.icns'),
    ),
    icon,
  )
})

test('Mac 缺少品牌图标时明确报错，不创建不完整的桌面应用', (context) => {
  const directory = fixture(context)

  assert.throws(
    () => writeMacDesktopLauncher(join(directory, 'missing'), directory),
    new RegExp('缺少 CodeR 桌面图标'),
  )

  assert.equal(existsSync(join(directory, 'CodeR.app')), false)
})

test('桌面模式默认关闭，按电脑保存，拒绝无效设置和 Linux 写入', (context) => {
  const dir = fixture(context)

  assert.equal(desktopMode(dir, 'win32').enabled, false)

  assert.throws(() => desktopMode(dir, 'win32', 'false'))

  assert.throws(() => desktopMode(dir, 'linux', true))

  const missing = desktopMode(dir, 'darwin', true, () => false)

  assert.equal(missing.browserMissing, true)

  assert.equal(missing.enabled, false)

  assert.equal(existsSync(join(dir, 'desktop-mode.flag')), false)

  desktopMode(dir, 'darwin', true, () => true)

  assert.equal(desktopMode(dir, 'darwin').enabled, true)

  assert.equal(desktopMode(dir, 'linux').supported, false)

  desktopMode(dir, 'darwin', false)

  assert.equal(desktopMode(dir, 'win32').enabled, false)
})

test('Mac 首屏按可用区域居中，排除顶部菜单栏和左侧 Dock', async () => {
  const screen = {
    frame: { size: { height: 900 } },
    visibleFrame: {
      origin: { x: 60, y: 0 },
      size: { width: 1400, height: 870 },
    },
  }
  const args = await windowArguments('darwin', async (file, args) => {
    assert.equal(file, '/usr/bin/osascript')
    const stdout = runInNewContext(args.at(-1), {
      ObjC: {
        /** 模拟加载 macOS 系统框架。 */
        import() {},
      },
      $: { NSScreen: { screens: { firstObject: screen } } },
    })

    return { stdout }
  })

  assert.deepEqual(args, [
    '--window-size=1008,696',
    '--window-position=256,117',
  ])

  assert.deepEqual(
    await windowArguments('win32', async () => ({ stdout: '[0,0,0,0]' })),
    [],
  )

  assert.deepEqual(
    await windowArguments('darwin', async () => {
      throw Error()
    }),
    [],
  )
})

for (const platform of ['darwin', 'win32']) {
  test(
    platform + ' 独立窗口传递完整地址，无浏览器或进程失败时返回失败',
    async (context) => {
      const previous = process.env.ProgramFiles

      if (!previous) {
        process.env.ProgramFiles = 'C:/Program Files'

        context.after(() => {
          delete process.env.ProgramFiles
        })
      }
      const url = 'http://127.0.0.1:9006/loading#abc'
      const placement = (os) =>
        windowArguments(os, async () => ({ stdout: '[0,0,1920,1040]' }))
      const openDesktopWindow = (url, os, launch, exists, attempted) =>
        launchWindow(url, os, launch, exists, attempted, placement)
      const directory = fixture(context)
      const missing = desktopMode(directory, platform, true, () => false)

      assert.equal(missing.enabled, false)

      assert.equal(missing.browserMissing, true)

      for (const name of ['Chrome', 'Edge']) {
        const result = desktopMode(directory, platform, true, (file) =>
          file.includes(name),
        )

        assert.equal(result.enabled, true)

        assert.equal(
          desktopMode(directory, platform, false, () => false).enabled,
          false,
        )
      }
      const calls = []
      const launch = (file, args) => {
        calls.push([file, args])
        const child = new EventEmitter()

        child.unref = () => {}

        queueMicrotask(() => child.emit('spawn'))

        return child
      }

      assert.equal(
        await openDesktopWindow(url, platform, launch, () => false),
        false,
      )

      assert.equal(
        await openDesktopWindow(url, platform, launch, () => true),
        true,
      )

      assert.equal(calls[0][1][0], '--app=' + url)

      assert.match(calls[0][0], new RegExp('Edge', 'i'))
      const attempted = new Set()
      const available = () => true

      await openDesktopWindow(url, platform, launch, available, attempted)

      await openDesktopWindow(url, platform, launch, available, attempted)

      assert.match(calls[1][0], new RegExp('Edge', 'i'))

      assert.match(calls[2][0], new RegExp('Chrome', 'i'))

      assert.equal(
        await openDesktopWindow(url, platform, launch, available, attempted),
        false,
      )
      const edgeOnly = (file) => file.includes('Edge')

      assert.equal(
        await openDesktopWindow(url, platform, launch, edgeOnly),
        true,
      )

      assert.match(calls[3][0], new RegExp('Edge', 'i'))

      assert.deepEqual(calls[3][1], calls[0][1])

      for (const [index, name] of [
        [0, 'Edge'],
        [2, 'Chrome'],
      ]) {
        const args = calls[index][1]

        assert.deepEqual(args.slice(1, 3), [
          '--window-size=1382,832',
          '--window-position=269,104',
        ])
        const profile = args.find((arg) => arg.startsWith('--user-data-dir='))

        assert.ok(profile?.endsWith(join('CodeR', 'Desktop', name)))

        assert.ok(args.includes('--disable-background-mode'))

        assert.ok(args.includes('--no-first-run'))
      }
      let first = true

      assert.equal(
        await openDesktopWindow(
          url,
          platform,
          () => {
            throw Error('failed')
          },
          () => {
            const value = first

            first = false

            return value
          },
        ),
        false,
      )
    },
  )
}

for (const platform of ['win32', 'darwin']) {
  test(
    '工作台入口每次读取桌面模式并保留目标页面 ' + platform,
    async (context) => {
      const workspace = fixture(context)
      const directory = fixture(context)
      const calls = []
      const url =
        'http://127.0.0.1:9012/#/pages/workspace/index?localSetup=fixture&desktopPet=knowledge'

      writeFileSync(join(workspace, 'release.json'), '{}')

      const options = {
        directory,
        workspace,
        platform,
        openTarget: async (target) => calls.push(['browser', target]),
        openWindowsWindow: async (target, root, profile) => {
          assert.equal(root, workspace)

          assert.equal(profile, directory)

          calls.push(['desktop', target])
        },
        openWindow: async (target, os) => {
          assert.equal(os, 'darwin')

          calls.push(['desktop', target])

          return true
        },
      }

      await openWorkspaceTarget(url, options)

      writeFileSync(join(directory, 'desktop-mode.flag'), '')

      await openWorkspaceTarget(url, options)

      rmSync(join(directory, 'desktop-mode.flag'))

      await openWorkspaceTarget(url, options)

      assert.deepEqual(calls, [
        ['browser', url],
        ['desktop', url],
        ['browser', url],
      ])
    },
  )
}

for (const scenario of ['success', 'retry', 'missing', 'timeout', 'install']) {
  test('桌面模式快捷方式 ' + scenario, async (context) => {
    const directory = fixture(context)

    desktopMode(directory, 'darwin', true, () => true)
    const opened = []
    const windows = []
    const app = await startInstaller({
      directory,
      platform: 'darwin',
      autoStart: scenario !== 'install',
      spawnWorker: () => new EventEmitter(),
      openTarget: async (url) => opened.push(url),
      openWindow: async (url) => {
        windows.push(url)

        if (
          scenario === 'success' ||
          (scenario === 'retry' && windows.length === 2)
        ) {
          await (await fetch(url)).text()
        }

        return scenario !== 'missing'
      },
      windowTimeout: 10,
    })

    context.after(() => {
      app.server.closeAllConnections()

      app.server.close()
    })

    await new Promise((resolve) => setTimeout(resolve, 40))
    const url =
      app.origin + (scenario === 'install' ? '/' : '/loading') + '#' + app.token

    const retry = scenario === 'retry' || scenario === 'timeout'

    assert.deepEqual(
      windows,
      scenario === 'install' ? [] : retry ? [url, url] : [url],
    )

    assert.deepEqual(
      opened,
      ['success', 'retry'].includes(scenario) ? [] : [url],
    )
  })
}
