import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { request } from 'node:http'
import { once } from 'node:events'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  copyFileSync,
  existsSync,
  realpathSync,
  rmSync,
  renameSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import {
  createUninstallPlan,
  targetIdentity,
  uninstallInstallation,
  verifyUninstallStaging,
} from '../uninstall-core.mjs'
import {
  ownedMacProcesses,
  parseMacProcesses,
  removeMacDesktopLauncher,
  shellQuote,
  macConfigurationInUse,
  verifyLinuxRemoval,
  stopLinux,
} from '../uninstall-platform.mjs'
import { prepareUninstaller } from '../uninstall.mjs'
import { startUninstaller } from '../uninstall-server.mjs'
import { windowsEnvironment } from '../uninstall-platform.mjs'
import { writeMacDesktopLauncher } from '../first-start-mac.mjs'

const source = new URL('../', import.meta.url)

/** 创建包含空格与中文路径的隔离安装；任何删除都限定在本测试的临时目录。
 * @param context 测试清理生命周期。
 */
function fixture(context) {
  const root = mkdtempSync(
    join(realpathSync(tmpdir()), 'coder-uninstall-test-'),
  )
  const home = join(root, 'user')
  const workspace = join(root, "中文 CodeR's App")
  const directory = join(home, '.coder')

  mkdirSync(join(workspace, 'scripts/installer'), { recursive: true })

  mkdirSync(directory, { recursive: true })

  writeFileSync(join(workspace, 'package.json'), '{"name":"coder"}')

  writeFileSync(join(workspace, 'Start-CodeR.command'), '#!/bin/bash\n')

  writeFileSync(join(workspace, 'scripts/delivery-files.json'), '[]')

  writeFileSync(
    join(directory, 'agent.env'),
    'fixture-only-private-configuration',
  )

  for (const name of [
    'uninstall-core.mjs',
    'uninstall-platform.mjs',
    'uninstall-server.mjs',
    'uninstall-windows.ps1',
    'uninstall-worker.mjs',
    'agent-startup-mac.mjs',
    'linux-proxy.mjs',
  ]) {
    copyFileSync(new URL(name, source), join(workspace, 'scripts', name))
  }

  for (const name of [
    'uninstall.html',
    'uninstall.js',
    'installer.css',
    'theme.js',
  ]) {
    copyFileSync(
      new URL('installer/' + name, source),
      join(workspace, 'scripts/installer', name),
    )
  }

  context.after(() => {
    assert.ok(resolve(root).startsWith(realpathSync(tmpdir()) + sep))

    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    })
  })

  return {
    root,
    home,
    workspace,
    directory,
    plan: createUninstallPlan(workspace, directory, home),
  }
}

for (const keepConfig of [true, false]) {
  test(
    '卸载先停止服务再删除安装，配置保留选择：' + keepConfig,
    async (context) => {
      const value = fixture(context)
      const events = []
      const outside = join(value.root, 'unrelated')

      mkdirSync(outside)

      writeFileSync(join(outside, 'keep.txt'), 'do-not-delete')

      symlinkSync(
        outside,
        join(value.workspace, 'external-link'),
        process.platform === 'win32' ? 'junction' : 'dir',
      )

      await uninstallInstallation(
        value.plan,
        keepConfig,
        {
          stopAndClean: async () => {
            assert.equal(existsSync(value.workspace), true)

            assert.equal(existsSync(value.directory), true)

            events.push('stop')
          },
        },
        (status) => events.push(status),
      )

      assert.deepEqual(events.slice(0, 3), ['stopping', 'stop', 'removing'])

      assert.equal(events.at(-1), 'completed')

      assert.equal(existsSync(value.workspace), false)

      assert.equal(existsSync(value.directory), keepConfig)

      assert.equal(
        readFileSync(join(outside, 'keep.txt'), 'utf8'),
        'do-not-delete',
      )
    },
  )
}

test('保留账号记录时仍卸载 CLI 程序，原有全局程序不受影响', async (context) => {
  const value = fixture(context)

  for (const type of ['codex', 'claude', 'deepseek', 'grok']) {
    for (const root of ['tools/clis', 'tools/cli-versions']) {
      mkdirSync(join(value.directory, root, type), { recursive: true })

      writeFileSync(join(value.directory, root, type, 'program'), 'fixture')
    }

    mkdirSync(join(value.directory, 'cli', type), { recursive: true })

    writeFileSync(
      join(value.directory, 'cli', type, 'credential.json'),
      'private-fixture',
    )
  }

  for (const provider of ['claude']) {
    for (const extension of ['ps1', 'command']) {
      writeFileSync(
        join(value.directory, 'login-' + provider + '.' + extension),
        'fixture-only-login',
      )
    }
  }
  const plan = createUninstallPlan(value.workspace, value.directory, value.home)

  await uninstallInstallation(plan, true, { stopAndClean: async () => {} })

  for (const root of ['tools/clis', 'tools/cli-versions']) {
    assert.equal(existsSync(join(value.directory, root)), false)
  }

  for (const provider of ['claude']) {
    for (const extension of ['ps1', 'command']) {
      assert.equal(
        existsSync(
          join(value.directory, 'login-' + provider + '.' + extension),
        ),
        false,
      )
    }
  }

  for (const type of ['codex', 'claude', 'deepseek', 'grok']) {
    assert.equal(
      readFileSync(
        join(value.directory, 'cli', type, 'credential.json'),
        'utf8',
      ),
      'private-fixture',
    )
  }
})

test('服务停止失败不删除目录；重试可继续，锁不会残留', async (context) => {
  const value = fixture(context)

  await assert.rejects(
    uninstallInstallation(value.plan, false, {
      stopAndClean: async () => {
        throw new Error('fixture service is busy')
      },
    }),
    new RegExp('service is busy'),
  )

  assert.equal(existsSync(value.workspace), true)

  assert.equal(existsSync(value.directory), true)

  assert.equal(
    existsSync(join(value.workspace, '.coder-uninstall.lock')),
    false,
  )

  await uninstallInstallation(value.plan, true, {
    stopAndClean: async () => {},
  })

  assert.equal(existsSync(value.workspace), false)
})

test('CLI 卸载路径清单被替换或删空时不停止服务、不删除目录', async (context) => {
  const value = fixture(context)

  for (const cliTools of [
    [],
    [{ path: join(value.root, 'outside') }, value.plan.cliTools[1]],
  ]) {
    await assert.rejects(
      uninstallInstallation({ ...value.plan, cliTools }, true, {
        stopAndClean: async () =>
          assert.fail('invalid CLI plan must not stop services'),
      }),
      new RegExp('CLI 卸载'),
    )

    assert.equal(existsSync(value.workspace), true)

    assert.equal(existsSync(value.directory), true)
  }
})

test('磁盘、用户目录、临时目录、重叠目录和卸载期间被替换的目标均不能删除', async (context) => {
  const value = fixture(context)

  for (const path of [
    dirname(resolve('/')),
    value.home,
    realpathSync(tmpdir()),
  ]) {
    assert.throws(
      () => targetIdentity(path, value.home),
      new RegExp('拒绝卸载'),
    )
  }

  assert.throws(
    () => createUninstallPlan(value.workspace, value.workspace, value.home),
    new RegExp('边界'),
  )

  renameSync(value.workspace, value.workspace + '-original')

  mkdirSync(value.workspace)

  writeFileSync(join(value.workspace, 'user.txt'), 'replacement-must-survive')

  await assert.rejects(
    uninstallInstallation(value.plan, false, {
      stopAndClean: async () => assert.fail('must not stop services'),
    }),
    new RegExp('已被替换'),
  )

  assert.equal(existsSync(join(value.workspace, 'user.txt')), true)
})

test('不沿链接卸载其他目录，临时目录自清理拒绝越界', (context) => {
  const value = fixture(context)
  const link = join(value.root, 'redirected')

  symlinkSync(
    value.workspace,
    link,
    process.platform === 'win32' ? 'junction' : 'dir',
  )

  assert.throws(
    () => targetIdentity(link, value.home),
    new RegExp('链接|重定向'),
  )

  assert.throws(() => verifyUninstallStaging(value.root), new RegExp('边界'))
})

test('卸载只识别已登记的 CodeR 数据迁移联接', async (context) => {
  const value = fixture(context)
  const destination = join(value.root, 'data-drive', '.coder')

  mkdirSync(dirname(destination))

  renameSync(value.directory, destination)

  symlinkSync(
    destination,
    value.directory,
    process.platform === 'win32' ? 'junction' : 'dir',
  )

  assert.throws(
    () => createUninstallPlan(value.workspace, value.directory, value.home),
    new RegExp('未经 CodeR 迁移'),
  )

  writeFileSync(
    join(destination, '.coder-migration-origin.json'),
    JSON.stringify({ source: value.directory, target: destination }),
  )

  const plan = createUninstallPlan(value.workspace, value.directory, value.home)

  assert.equal(plan.configuration.path, destination)

  assert.equal(plan.configurationAlias.path, value.directory)

  await uninstallInstallation(plan, false, { stopAndClean: async () => {} })

  assert.equal(existsSync(destination), false)

  assert.equal(existsSync(value.directory), false)
})

test('卸载清除新数据目录和指向，保留之前的原资料', async (context) => {
  const value = fixture(context)
  const target = join(value.root, 'data-drive', '.coder')
  const path = value.directory + '.location.json'
  const id = randomUUID()

  mkdirSync(target, { recursive: true })

  writeFileSync(
    path,
    JSON.stringify({ id, target, previous: [value.directory] }),
  )
  const plan = createUninstallPlan(value.workspace, target, value.home, {
    anchor: value.directory,
    path,
    id,
  })

  await uninstallInstallation(plan, false, { stopAndClean: async () => {} })

  assert.equal(existsSync(target), false)

  assert.equal(existsSync(path), false)

  assert.equal(
    readFileSync(join(value.directory, 'agent.env'), 'utf8'),
    'fixture-only-private-configuration',
  )
})

test('Mac 进程识别保留相邻安装、其他 Node 和 PID 重用的创建时间信息', () => {
  const root = '/Users/test/CodeR App'
  const list =
    parseMacProcesses(`101 1 Sun Oct 18 19:02:22 2026 node "${root}/apps/pc-agent/app/main.mjs"
102 101 Sun Oct 18 19:02:23 2026 codex-child
103 1 Sun Oct 18 19:02:23 2026 node "${root}-other/apps/pc-agent/app/main.mjs"
104 1 Sun Oct 18 19:02:23 2026 node /other/main.mjs
105 1 Sun Oct 18 19:02:23 2026 Code "${root}/apps/pc-agent/app/main.mjs"
106 1 Sun Oct 18 19:02:23 2026 /usr/bin/osascript -l JavaScript - /Users/test/.coder "${root}/scripts/desktop-pet"
107 1 Sun Oct 18 19:02:23 2026 /usr/bin/osascript -l JavaScript - /Users/test/.coder "${root}-other/scripts/desktop-pet"
108 1 Sun Oct 18 19:02:23 2026 /usr/bin/osascript -l JavaScript "${root}/scripts/desktop-pet"`)

  assert.equal(list.length, 8)

  assert.equal(list[0].started, 'Sun Oct 18 19:02:22 2026')

  assert.deepEqual(
    ownedMacProcesses(list, root).map((item) => item.pid),
    [101, 102, 106],
  )
})

test('Mac 识别外部 Node 单独运行的各 CLI 代理和 Claude 登录入口，保留相邻安装及编辑器', () => {
  const workspace = '/Users/test/CodeR App'
  const entries = [
    'claude/main',
    'grok/main',
    'api/main',
    'claude/login',
    'deepseek/main',
  ]

  for (const [layout, extension] of [
    ['src', 'ts'],
    ['app', 'mjs'],
  ]) {
    for (const entry of entries) {
      const path = `apps/pc-agent/${layout}/${entry}.${extension}`
      const processes =
        parseMacProcesses(`101 1 Sun Oct 18 19:02:22 2026 /usr/local/bin/node "${workspace}/${path}"
102 101 Sun Oct 18 19:02:23 2026 cli-child
103 1 Sun Oct 18 19:02:23 2026 /usr/local/bin/node "${workspace}-other/${path}"
104 1 Sun Oct 18 19:02:23 2026 Code "${workspace}/${path}"`)

      assert.deepEqual(
        ownedMacProcesses(processes, workspace).map((item) => item.pid),
        [101, 102],
        path,
      )
    }
  }
})

test('Mac 删除共享配置前检查目录参数和子文件引用，保留相邻同名前缀目录', () => {
  const directory = '/Users/test/CodeR Config/.coder'

  for (const command of [
    `node /other/agent.mjs --directory "${directory}"`,
    `node /other/agent.mjs --directory '${directory}'`,
    `node "${directory}/tools/clis/cli.js"`,
  ]) {
    assert.equal(macConfigurationInUse([{ command }], directory), true, command)
  }

  assert.equal(
    macConfigurationInUse(
      [{ command: `node "${directory}-other/agent.mjs"` }],
      directory,
    ),
    false,
  )
})

test('Mac 仅移除当前安装生成的桌面应用，保留另一安装的同名入口', (context) => {
  const value = fixture(context)
  const desktop = join(value.home, 'Desktop')
  const contents = join(desktop, 'CodeR.app/Contents')

  mkdirSync(join(contents, 'MacOS'), { recursive: true })

  writeFileSync(
    join(contents, 'Info.plist'),
    '<string>local.coder.launcher</string>',
  )

  writeFileSync(
    join(contents, 'MacOS/CodeR'),
    'exec /bin/bash ' +
      shellQuote(join(value.workspace + '-other', 'Start-CodeR.command')) +
      ' --open',
  )

  removeMacDesktopLauncher(value.workspace, desktop)

  assert.equal(existsSync(contents), true)

  writeFileSync(
    join(contents, 'MacOS/CodeR'),
    'exec /bin/bash ' +
      shellQuote(join(value.workspace, 'Start-CodeR.command')) +
      ' --open',
  )

  removeMacDesktopLauncher(value.workspace, desktop)

  assert.equal(existsSync(join(desktop, 'CodeR.app')), false)
})

for (const keepConfig of [true, false]) {
  test(
    'Mac 原生卸载完整流程停止后台服务、清理桌面入口并自清理，保留配置：' +
      keepConfig,
    { skip: process.platform !== 'darwin', timeout: 30000 },
    async (context) => {
      const value = fixture(context)
      const entry = join(value.workspace, 'apps/pc-agent/app/main.mjs')
      const webEntry = join(value.workspace, 'scripts/release-web.mjs')
      const desktop = join(value.home, 'Desktop')

      mkdirSync(dirname(entry), { recursive: true })

      mkdirSync(join(value.workspace, 'scripts/assets'), { recursive: true })

      writeFileSync(
        join(value.workspace, 'scripts/assets/coder-logo.icns'),
        'fixture-icon',
      )

      writeFileSync(entry, 'setInterval(() => {}, 1000)')

      writeFileSync(webEntry, 'setInterval(() => {}, 1000)')

      writeMacDesktopLauncher(value.workspace, desktop)
      const agent = spawn(process.execPath, [entry], { stdio: 'ignore' })
      const web = spawn(process.execPath, [webEntry], { stdio: 'ignore' })
      const other = spawn(
        process.execPath,
        ['-e', 'setInterval(() => {}, 1000)'],
        { stdio: 'ignore' },
      )

      context.after(() => {
        agent.kill()

        web.kill()

        other.kill()
      })

      await Promise.all([
        once(agent, 'spawn'),
        once(web, 'spawn'),
        once(other, 'spawn'),
      ])
      const app = await prepareUninstaller(value.workspace, value.directory, {
        home: value.home,
        openBrowser: false,
      })
      const headers = {
        'X-CodeR-Uninstall': app.token,
        'Content-Type': 'application/json',
      }

      context.after(async () => {
        try {
          await fetch(app.origin + '/close', {
            method: 'POST',
            headers,
            signal: AbortSignal.timeout(1000),
          })
        } catch {
          // 一次性卸载服务可能已经关闭。
        }
      })

      assert.equal(
        (
          await fetch(app.origin + '/uninstall', {
            method: 'POST',
            headers,
            body: JSON.stringify({ keepConfig }),
          })
        ).status,
        202,
      )
      let state

      for (let attempt = 0; attempt < 150; attempt++) {
        state = await fetch(app.origin + '/state', { headers }).then(
          (response) => response.json(),
        )

        if (['completed', 'failed'].includes(state.status)) {
          break
        }

        await new Promise((ready) => setTimeout(ready, 100))
      }

      assert.equal(state.status, 'completed', state.detail)

      assert.equal(existsSync(value.workspace), false)

      assert.equal(existsSync(value.directory), keepConfig)

      assert.equal(existsSync(join(desktop, 'CodeR.app')), false)

      assert.ok(agent.exitCode !== null || agent.signalCode !== null)

      assert.ok(web.exitCode !== null || web.signalCode !== null)

      assert.equal(other.exitCode, null)

      await fetch(app.origin + '/close', { method: 'POST', headers })

      for (
        let attempt = 0;
        attempt < 50 && existsSync(app.staging);
        attempt++
      ) {
        await new Promise((ready) => setTimeout(ready, 100))
      }

      assert.equal(existsSync(app.staging), false)
    },
  )
}

test('卸载服务只接受本机鉴权及布尔选择，拒绝路径注入、跨站请求和重复执行，取消不卸载', async (context) => {
  const value = fixture(context)
  const staging = join(
    realpathSync(tmpdir()),
    'coder-uninstall-' + randomUUID(),
  )

  mkdirSync(staging)

  for (const [from, to] of [
    ['uninstall.html', 'index.html'],
    ['uninstall.js', 'uninstall.js'],
    ['installer.css', 'installer.css'],
    ['theme.js', 'theme.js'],
  ]) {
    copyFileSync(new URL('installer/' + from, source), join(staging, to))
  }

  writeFileSync(join(staging, 'plan.json'), JSON.stringify(value.plan))
  let calls = 0
  let release
  const gate = new Promise((ready) => {
    release = ready
  })
  const app = await startUninstaller({
    staging,
    openBrowser: false,
    cleanup: () => rmSync(staging, { recursive: true, force: true }),
    uninstall: async (_plan, _keep, _platform, progress) => {
      calls++

      await gate

      progress('completed', 'fixture completed')
    },
  })

  context.after(() => {
    app.dispose()
  })
  const headers = {
    'X-CodeR-Uninstall': app.token,
    'Content-Type': 'application/json',
  }
  const post = (body, extra = {}) =>
    fetch(app.origin + '/uninstall', {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    })

  assert.equal((await fetch(app.origin + '/state')).status, 403)

  assert.equal(
    (await post({ keepConfig: false }, { Origin: 'https://evil.invalid' }))
      .status,
    403,
  )

  assert.equal(
    (await post({ keepConfig: false, workspace: value.root })).status,
    400,
  )

  assert.equal((await post({ keepConfig: 'false' })).status, 400)

  assert.equal((await post({ keepConfig: true })).status, 202)

  assert.equal((await post({ keepConfig: false })).status, 409)

  assert.equal(calls, 1)

  release()

  await new Promise((ready) => setImmediate(ready))

  assert.equal(existsSync(value.workspace), true)

  await fetch(app.origin + '/close', { method: 'POST', headers })

  assert.equal(existsSync(value.workspace), true)
})

for (const { keepConfig, fromSettings } of [
  { keepConfig: false, fromSettings: false },
  { keepConfig: true, fromSettings: false },
  { keepConfig: false, fromSettings: true },
  { keepConfig: true, fromSettings: true },
]) {
  test(
    `Windows 从${fromSettings ? '代理设置' : '独立入口'}卸载，关闭隔离代理、网页和桌宠，保留配置：` +
      keepConfig,
    { skip: process.platform !== 'win32', timeout: 120000 },
    async (context) => {
      const value = fixture(context)
      const entry = join(value.workspace, 'apps/pc-agent/app/main.mjs')

      mkdirSync(dirname(entry), { recursive: true })

      writeFileSync(
        entry,
        `import { prepareUninstaller } from ${JSON.stringify(new URL('../uninstall.mjs', import.meta.url).href)}
process.on('message', async (settings) => {
  try {
    const app = await prepareUninstaller(settings.workspace, settings.directory, {
      openBrowser: false,
      elevateWindows: false,
      systemDirectories: settings.systemDirectories,
    })
    process.send(app)
  } catch (error) {
    process.send({ error: error.message })
  }
})
setInterval(() => {}, 1000)`,
      )
      const agent = spawn(process.execPath, [entry], {
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      })
      const other = spawn(
        process.execPath,
        ['-e', 'setInterval(() => {}, 1000)'],
        { stdio: 'ignore' },
      )
      const webEntry = join(value.workspace, 'scripts/release-web.mjs')

      writeFileSync(webEntry, 'setInterval(() => {}, 1000)')
      const web = spawn(process.execPath, [webEntry], { stdio: 'ignore' })
      const petEntry = join(
        fromSettings ? join(value.workspace, 'scripts') : value.directory,
        'desktop-pet/windows.ps1',
      )

      mkdirSync(dirname(petEntry), { recursive: true })

      writeFileSync(petEntry, 'while ($true) { Start-Sleep -Seconds 1 }')
      const pet = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', petEntry],
        { windowsHide: true, stdio: 'ignore' },
      )
      const desktop = join(value.root, 'desktop')
      const startup = join(value.root, 'startup')

      mkdirSync(desktop)

      mkdirSync(startup)
      const makeLinks = join(value.root, 'make-links.ps1')

      writeFileSync(
        makeLinks,
        `param([string]$Workspace,[string]$Desktop,[string]$Startup)
$shell=New-Object -ComObject WScript.Shell
foreach($folder in @($Desktop,$Startup)){
 $own=$shell.CreateShortcut((Join-Path $folder 'CodeR.lnk'))
 $own.TargetPath=Join-Path $env:SystemRoot 'System32\\wscript.exe'
 $own.WorkingDirectory=$Workspace
 $own.Arguments='"'+(Join-Path $Workspace 'Start-CodeR.vbs')+'" --open'
 $own.Save()
 $other=$shell.CreateShortcut((Join-Path $folder 'Other.lnk'))
 $other.TargetPath=Join-Path $env:SystemRoot 'System32\\notepad.exe'
 $other.WorkingDirectory=Split-Path -Parent $Workspace
 $other.Save()
}
`,
      )

      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-File',
          makeLinks,
          '-Workspace',
          value.workspace,
          '-Desktop',
          desktop,
          '-Startup',
          startup,
        ],
        { env: windowsEnvironment() },
      )

      context.after(() => {
        agent.kill()

        other.kill()

        web.kill()

        pet.kill()
      })

      await once(agent, 'spawn')
      let app

      if (fromSettings) {
        const ready = once(agent, 'message')

        agent.send({
          workspace: value.workspace,
          directory: value.directory,
          systemDirectories: { desktop, startup },
        })

        const [result] = await ready

        app = result

        assert.equal(app.error, undefined, app.error)
      } else {
        app = await prepareUninstaller(value.workspace, value.directory, {
          openBrowser: false,
          elevateWindows: false,
          systemDirectories: { desktop, startup },
        })
      }
      const headers = {
        'X-CodeR-Uninstall': app.token,
        'Content-Type': 'application/json',
      }

      context.after(async () => {
        try {
          await fetch(app.origin + '/close', {
            method: 'POST',
            headers,
            signal: AbortSignal.timeout(2000),
          })
        } catch {
          /* The service may already have cleaned itself. */
        }
      })

      assert.equal(existsSync(value.workspace), true)

      assert.equal(
        (
          await fetch(app.origin + '/uninstall', {
            method: 'POST',
            headers,
            body: JSON.stringify({ keepConfig }),
          })
        ).status,
        202,
      )
      let state

      for (let attempt = 0; attempt < 300; attempt++) {
        state = await fetch(app.origin + '/state', { headers }).then(
          (response) => response.json(),
        )

        if (['completed', 'failed'].includes(state.status)) {
          break
        }

        await new Promise((ready) => setTimeout(ready, 200))
      }

      assert.equal(state.status, 'completed', state.detail)

      assert.equal(existsSync(value.workspace), false)

      assert.equal(existsSync(value.directory), keepConfig)

      if (keepConfig) {
        assert.equal(
          readFileSync(join(value.directory, 'agent.env'), 'utf8'),
          'fixture-only-private-configuration',
        )
      }

      for (const directory of [desktop, startup]) {
        assert.equal(existsSync(join(directory, 'CodeR.lnk')), false)

        assert.equal(existsSync(join(directory, 'Other.lnk')), true)
      }

      assert.notEqual(agent.exitCode, null)

      assert.notEqual(web.exitCode, null)

      assert.notEqual(pet.exitCode, null)

      assert.equal(other.exitCode, null)

      await fetch(app.origin + '/close', { method: 'POST', headers })

      for (
        let attempt = 0;
        attempt < 200 && existsSync(app.staging);
        attempt++
      ) {
        await new Promise((ready) => setTimeout(ready, 100))
      }

      assert.equal(
        existsSync(app.staging),
        false,
        'temporary uninstaller must remove itself',
      )
    },
  )
}

test(
  '网页取消会清理独立卸载器，安装目录和私有配置完整保留',
  { skip: process.platform !== 'win32', timeout: 60000 },
  async (context) => {
    const value = fixture(context)
    const app = await prepareUninstaller(value.workspace, value.directory, {
      openBrowser: false,
      elevateWindows: false,
    })

    await fetch(app.origin + '/close', {
      method: 'POST',
      headers: { 'X-CodeR-Uninstall': app.token },
    })

    for (let attempt = 0; attempt < 400 && existsSync(app.staging); attempt++) {
      await new Promise((ready) => setTimeout(ready, 100))
    }

    assert.equal(existsSync(app.staging), false)

    assert.equal(existsSync(value.workspace), true)

    assert.equal(
      readFileSync(join(value.directory, 'agent.env'), 'utf8'),
      'fixture-only-private-configuration',
    )
  },
)

test('同时读取请求体的两个卸载请求只执行一次，失败后可重试且关闭不触发删除', async (context) => {
  const value = fixture(context)
  const staging = join(
    realpathSync(tmpdir()),
    'coder-uninstall-' + randomUUID(),
  )

  mkdirSync(staging)

  for (const [from, to] of [
    ['uninstall.html', 'index.html'],
    ['uninstall.js', 'uninstall.js'],
    ['installer.css', 'installer.css'],
    ['theme.js', 'theme.js'],
  ]) {
    copyFileSync(new URL('installer/' + from, source), join(staging, to))
  }

  writeFileSync(join(staging, 'plan.json'), JSON.stringify(value.plan))
  let calls = 0
  let release
  const gate = new Promise((ready) => {
    release = ready
  })
  const app = await startUninstaller({
    staging,
    openBrowser: false,
    cleanup: () => rmSync(staging, { recursive: true, force: true }),
    uninstall: async (_plan, _keep, _platform, progress) => {
      calls++

      if (calls === 1) {
        await gate

        throw new Error('fixture stop failure')
      }

      progress('completed', 'fixture retried')
    },
  })

  context.after(() => app.dispose())
  const headers = {
    'X-CodeR-Uninstall': app.token,
    'Content-Type': 'application/json',
  }
  const pending = () => {
    let resolveResult
    const result = new Promise((ready) => {
      resolveResult = ready
    })
    const req = request(
      app.origin + '/uninstall',
      { method: 'POST', headers },
      (response) => {
        response.resume()

        response.on('end', () => resolveResult(response.statusCode))
      },
    )

    req.write('{"keepConfig":')

    return { req, result }
  }
  const first = pending()
  const second = pending()

  await new Promise((ready) => setTimeout(ready, 50))

  first.req.end('true}')

  second.req.end('true}')

  assert.deepEqual(
    (await Promise.all([first.result, second.result])).sort(),
    [202, 409],
  )

  assert.equal(calls, 1)

  release()

  await new Promise((ready) => setImmediate(ready))
  const failed = await fetch(app.origin + '/state', { headers }).then(
    (response) => response.json(),
  )

  assert.equal(failed.status, 'failed')

  assert.equal(failed.detail, 'fixture stop failure')

  assert.equal(
    (
      await fetch(app.origin + '/uninstall', {
        method: 'POST',
        headers,
        body: '{"keepConfig":true}',
      })
    ).status,
    202,
  )

  await new Promise((ready) => setImmediate(ready))

  assert.equal(calls, 2)

  assert.equal(existsSync(value.workspace), true)
})

test('卸载入口和执行权限同时进入源码与正式包清单，正式包工作进程仍可独立运行', () => {
  const required = JSON.parse(
    readFileSync(new URL('../delivery-files.json', import.meta.url), 'utf8'),
  )
  const builder = readFileSync(
    new URL('../prepare-release.mjs', import.meta.url),
    'utf8',
  )

  for (const entry of [
    'Uninstall-CodeR.cmd',
    'Uninstall-CodeR.vbs',
    'Uninstall-CodeR.command',
    'scripts/uninstall.mjs',
    'scripts/uninstall-worker.mjs',
    'scripts/uninstall-server.mjs',
    'scripts/uninstall-windows.ps1',
    'scripts/installer/uninstall.html',
    'scripts/installer/uninstall.js',
  ]) {
    assert.ok(required.includes(entry), entry)
  }

  assert.match(builder, new RegExp("'uninstall-worker\\.mjs'"))

  assert.match(builder, new RegExp("'Uninstall-CodeR\\.command'"))

  assert.match(
    readFileSync(new URL('../finalize-delivery.mjs', import.meta.url), 'utf8'),
    new RegExp('\\\\\\.\\(\\?:command\\|sh\\)\\$'),
  )

  assert.match(
    readFileSync(
      new URL('../../Uninstall-CodeR.command', import.meta.url),
      'utf8',
    ),
    new RegExp('node-darwin-\\$TASK_ARCH\\/node'),
  )
})

test('Linux 卸载拒绝挂载点，停止失败保留文件且不结束无关进程', async (context) => {
  const value = fixture(context)

  verifyLinuxRemoval(value.plan, true, '')

  const mount = value.workspace.replaceAll(' ', String.raw`\040`)

  assert.throws(
    () =>
      verifyLinuxRemoval(
        value.plan,
        true,
        '1 0 0:1 / ' + mount + '/data rw - ext4 none rw',
      ),
    new RegExp('挂载'),
  )

  let signals = 0

  await stopLinux(value.plan, true, {
    mountInfo: '',
    execute: async () => ({
      stdout: '100 1 Mon Nov  2 12:00:00 2026 /usr/bin/node /other/service.mjs',
    }),
    kill: () => signals++,
  })

  assert.equal(signals, 0)

  assert.equal(existsSync(value.workspace), true)

  await assert.rejects(
    stopLinux(value.plan, true, {
      mountInfo: '',
      execute: async () => {
        throw new Error('ps failed')
      },
    }),
    new RegExp('ps failed'),
  )

  assert.equal(existsSync(value.workspace), true)
})
