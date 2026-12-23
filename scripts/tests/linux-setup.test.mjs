import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import {
  runLinuxSetup,
  linuxNpmPath,
  writeLinuxService,
  superviseLinuxServices,
} from '../first-start-linux.mjs'
import { startInstaller } from '../installer-server.mjs'
import { linuxAgentStartup } from '../agent-startup-linux.mjs'

/** 创建隔离的 Linux 安装路径，结束后仅清理本次临时目录。
 * @param context 当前测试生命周期。
 */
function fixture(context) {
  const root = mkdtempSync(join(tmpdir(), 'coder-linux-test-'))

  context.after(() => rmSync(root, { recursive: true, force: true }))

  return root
}

test('Linux 应用开机设置复用用户服务，开启失败撤销启用且始终保留当前服务', async (context) => {
  const workspace = fixture(context)
  const directory = join(workspace, 'profile')
  const runtime = join(workspace, 'node')
  const options = {
    workspace,
    directory,
    runtime,
    uid: 1001,
    systemdAvailable: true,
    userBusAvailable: true,
  }
  const calls = []
  let servicePath = ''
  let enabled = false
  let linger = false
  let deny = true
  const execute = async (program, args) => {
    calls.push([program, ...args])

    if (program === 'loginctl') {
      if (args.includes('enable-linger')) {
        if (deny) {
          throw new Error('policy denied')
        }

        linger = true
      }

      return { stdout: linger ? 'yes\n' : 'no\n' }
    }

    switch (args[2]) {
      case 'show':
        return {
          stdout: servicePath
            ? `LoadState=loaded\nUnitFileState=${enabled ? 'enabled' : 'disabled'}\nFragmentPath=${servicePath}\nWorkingDirectory=${workspace}\n`
            : 'LoadState=not-found\n',
        }
      case 'enable':
        if (!servicePath) {
          servicePath = args[3]
        }

        enabled = true
        break
      case 'disable':
        enabled = false
        break
      default:
        assert.fail('不应启动或停止当前服务')
    }

    return { stdout: '' }
  }
  const request = (action) => linuxAgentStartup(action, { ...options, execute })

  assert.equal((await request('status')).enabled, false)

  await assert.rejects(request('enable'), new RegExp('linger.*policy denied'))

  assert.equal(enabled, false)

  deny = false

  assert.equal((await request('enable')).enabled, true)

  assert.equal((await request('status')).enabled, true)

  assert.equal((await request('disable')).enabled, false)

  assert.equal(linger, true)

  assert.ok(calls.every((args) => !args.includes('--now')))

  assert.match(
    readFileSync(servicePath, 'utf8'),
    new RegExp('WantedBy=default.target'),
  )

  await assert.rejects(
    linuxAgentStartup('enable', {
      ...options,
      directory: join(workspace, 'other'),
      execute,
    }),
    new RegExp('不同的 CodeR 配置目录'),
  )
})

test('systemd 托管两个新服务，异常退出停止同组服务，拒绝接管独立进程', async () => {
  const children = []
  const statuses = []
  const options = {
    onStop: (code) => statuses.push(code),
    spawn: (_program, _args, settings) => {
      assert.equal(settings.detached, false)
      const child = new EventEmitter()

      child.killed = false

      child.kill = () => {
        child.killed = true
      }

      children.push(child)

      return child
    },
    startServices: async (settings) => {
      assert.equal(settings.supervise, true)

      settings.spawn('node', ['agent'], {})

      settings.spawn('node', ['web'], {})
    },
  }
  const service = await superviseLinuxServices(options)

  children[0].emit('exit', 1)

  assert.equal(children[1].killed, true)

  assert.deepEqual(statuses, [1])

  service.stop(0)

  assert.deepEqual(statuses, [1])

  await assert.rejects(
    superviseLinuxServices({ ...options, startServices: async () => {} }),
    new RegExp('独立启动两个服务'),
  )

  assert.deepEqual(statuses, [1, 1])
})

test('Linux 网页安装保留鉴权与 CLI 选择，不调用桌面入口', async (context) => {
  const directory = fixture(context)
  const calls = []
  const worker = new EventEmitter()
  const app = await startInstaller({
    directory,
    platform: 'linux',
    openTarget: () => assert.fail('Linux must not launch a desktop app'),
    spawnWorker: (program, args) => {
      calls.push({ program, args })

      return worker
    },
  })

  context.after(() => {
    app.server.closeAllConnections()

    app.server.close()
  })
  const headers = { 'X-CodeR-Setup': app.token }
  const request = (path, method = 'GET') =>
    fetch(app.origin + path, { method, headers })

  assert.equal((await fetch(app.origin + '/state')).status, 403)
  const state = await (await request('/state')).json()

  assert.equal(state.platform, 'linux')

  assert.equal(state.autoStart, false)

  assert.equal(calls.length, 0)

  assert.equal((await request('/directory', 'POST')).status, 409)

  assert.equal((await request('/logs', 'GET')).status, 200)

  await request(
    '/start?withKimi=0&withClaude=0&withGemini=0&withDeepCode=0',
    'POST',
  )

  await request('/start', 'POST')

  assert.equal(calls.length, 1)

  assert.equal(calls[0].program, process.execPath)

  assert.match(calls[0].args[0], new RegExp('first-start-linux\\.mjs$'))

  assert.equal(calls[0].args.includes('--without-claude'), false)

  assert.equal(calls[0].args.includes('--without-kimi'), false)

  writeFileSync(
    app.progressFile,
    JSON.stringify({ status: 'completed', step: 6 }),
  )

  worker.emit('exit', 0)

  assert.equal((await (await request('/state')).json()).status, 'completed')
})

/** 准备真实安装流程，仅替换系统命令和后台服务。
 * @param context 当前测试生命周期。
 */
function setupFixture(context) {
  const root = fixture(context)
  const workspace = join(root, 'CodeR 中文')
  const directory = join(root, 'private')
  const npm = join(root, 'lib/node_modules/npm/bin/npm-cli.js')
  const progress = join(directory, 'setup/state.json')
  const calls = []

  for (const path of [workspace, dirname(npm), dirname(progress)]) {
    mkdirSync(path, { recursive: true })
  }

  writeFileSync(npm, '// test npm')

  writeFileSync(join(workspace, 'package-lock.json'), '{}')

  writeFileSync(join(directory, 'agent.env'), 'existing-config')

  const options = {
    workspace,
    directory,
    npmPath: npm,
    nodePath: '/usr/bin/node',
    args: ['--without-kimi'],
    execute: async (_program, args) => {
      calls.push(args)

      return {
        stdout: JSON.stringify(args.includes('inspect') ? {} : { directory }),
      }
    },
    spawn: (_program, args) => {
      calls.push(args)
      const child = new EventEmitter()

      mkdirSync(join(workspace, 'node_modules'), { recursive: true })

      queueMicrotask(() => child.emit('exit', 0))

      return child
    },
    startServices: async (options) => {
      assert.equal(options.directory, directory)

      calls.push(['services'])

      return { ready: true }
    },
  }

  return { root, workspace, directory, progress, calls, options }
}

test('Linux 安装执行现有依赖与 CLI 流程，生成服务模板并保留配置', async (context) => {
  const { root, directory, progress, calls, options } = setupFixture(context)

  await runLinuxSetup(progress, options)

  assert.equal(JSON.parse(readFileSync(progress)).status, 'completed')

  assert.equal(
    readFileSync(join(directory, 'agent.env'), 'utf8'),
    'existing-config',
  )

  assert.ok(calls.some((args) => args.includes('ci')))

  assert.ok(calls.some((args) => args.includes('prepare-codex')))

  assert.equal(
    calls.some((args) => args.includes('configure-installation')),
    false,
  )

  assert.ok(calls.some((args) => args.includes('verify-clis')))

  assert.match(
    readFileSync(join(directory, 'systemd/coder.service'), 'utf8'),
    new RegExp('--supervise'),
  )

  assert.equal(existsSync(join(root, 'Desktop')), false)

  await assert.rejects(
    runLinuxSetup(progress, {
      ...options,
      startServices: async () => ({ paused: true }),
    }),
    new RegExp('尚未就绪'),
  )

  assert.equal(JSON.parse(readFileSync(progress)).status, 'failed')
})

test('Linux npm 缺失时明确失败，服务路径拒绝换行且正确转义 systemd 字符', (context) => {
  const root = fixture(context)

  assert.throws(
    () => linuxNpmPath(join(root, 'bin/node'), { PATH: '' }),
    new RegExp('npm'),
  )

  assert.throws(
    () =>
      writeLinuxService({
        workspace: '/bad\npath',
        directory: root,
        runtime: '/node',
      }),
    new RegExp('控制字符'),
  )

  writeLinuxService({
    workspace: '/srv/CodeR $name% 中文',
    directory: root,
    runtime: '/usr/bin/node',
  })
  const content = readFileSync(join(root, 'systemd/coder.service'), 'utf8')

  assert.match(content, new RegExp('\\$\\$name%%'))

  assert.match(content, new RegExp('Restart=on-failure'))

  assert.match(content, new RegExp('UMask=0077'))
})

test('单命令安装保留 CLI 选择，完成后输出公网地址，失败不报告成功', async (context) => {
  const { installLinux, linuxInstallationArgs } =
    await import('../install-linux.mjs')
  const directory = fixture(context)
  const logs = []

  writeFileSync(
    join(directory, 'installation.json'),
    JSON.stringify({ deepseek: false }),
  )

  assert.ok(linuxInstallationArgs([], directory).includes('--without-deepcode'))

  assert.ok(
    !linuxInstallationArgs(['--with-deepcode'], directory).includes(
      '--without-deepcode',
    ),
  )

  assert.throws(
    () =>
      linuxInstallationArgs(
        ['--with-deepcode', '--without-deepcode'],
        directory,
      ),
    new RegExp('冲突'),
  )

  assert.throws(
    () => linuxInstallationArgs(['--unknown'], directory),
    new RegExp('未知'),
  )

  const options = {
    platform: 'linux',
    directory,
    workspace: directory,
    args: [],
    environment: { SSH_CONNECTION: '1.2.3.4 1234 203.0.113.8 22' },
    log: (line) => logs.push(line),
    setup: async (progress) =>
      writeFileSync(progress, JSON.stringify({ status: 'completed' })),
    execute: async () => ({
      stdout: JSON.stringify({ port: 8787, token: 'fixture-secret' }),
    }),
  }

  await installLinux(options)

  assert.ok(logs.includes('网页：http://203.0.113.8:9006'))

  assert.ok(logs.includes('连接地址：ws://203.0.113.8:8787'))

  logs.length = 0

  await assert.rejects(
    installLinux({
      ...options,
      setup: async (progress) =>
        writeFileSync(
          progress,
          JSON.stringify({ status: 'failed', detail: '模拟失败' }),
        ),
    }),
    new RegExp('模拟失败'),
  )

  assert.ok(!logs.some((line) => line.includes('安装完成')))
})

test('基础安装只准备 Codex，不再安装 Deep Code', async (context) => {
  const { progress, calls, options } = setupFixture(context)
  const command = options.execute
  const spawn = options.spawn

  options.args = []

  options.execute = (program, args, settings) => {
    assert.notEqual(program, 'git')

    assert.notEqual(program, 'yum')

    return command(program, args, settings)
  }

  options.spawn = (program, args, settings) => {
    assert.notEqual(program, 'git')

    assert.notEqual(program, 'yum')

    return spawn(program, args, settings)
  }

  await runLinuxSetup(progress, options)

  assert.equal(JSON.parse(readFileSync(progress)).status, 'completed')

  assert.equal(
    calls.some((args) => args.includes('@vegamo/deepcode-cli@latest')),
    false,
  )

  assert.ok(calls.some((args) => args.includes('prepare-codex')))
})
