import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  writeFileSync,
  realpathSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  privateConfigAnchor,
  privateConfigDirectory,
  privateConfigLocation,
  privateConfigLocationFile,
  projectRoot,
} from '../config/local.mjs'
import { createUninstallPlan } from './uninstall-core.mjs'
import {
  cleanUninstallStaging,
  windowsEnvironment,
} from './uninstall-platform.mjs'

/** 将卸载器和最小 Node 运行时移到项目之外，不在用户配置中创建文件。
 * @param workspace 要由用户在网页中确认删除的安装目录。
 * @param directory 当前私有配置目录。
 * @param options 测试可提供隔离用户目录并关闭自动打开浏览器。
 */
export async function prepareUninstaller(
  workspace = projectRoot,
  directory = privateConfigAnchor(),
  options = {},
) {
  const anchor = resolve(directory)
  const pointer = privateConfigLocation(anchor)
  const activeDirectory = pointer
    ? privateConfigDirectory({ CODER_CONFIG_DIR: anchor })
    : directory
  const plan = createUninstallPlan(
    workspace,
    activeDirectory,
    options.home,
    pointer && {
      anchor,
      path: privateConfigLocationFile(anchor),
      id: pointer.id,
    },
  )

  if (options.gateway) {
    plan.gateway = { ...options.gateway, secret: randomUUID() + randomUUID() }
  }

  if (process.platform === 'win32') {
    const result = await promisify(execFile)(
      join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32/WindowsPowerShell/v1.0/powershell.exe',
      ),
      [
        '-NoProfile',
        '-Command',
        "[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false); @{ sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; desktop=[Environment]::GetFolderPath('Desktop'); startup=[Environment]::GetFolderPath('Startup') } | ConvertTo-Json -Compress",
      ],
      { encoding: 'utf8', windowsHide: true, env: windowsEnvironment() },
    )

    plan.windows = {
      ...JSON.parse(result.stdout),
      ...options.systemDirectories,
    }
  }
  const staging = join(
    realpathSync(tmpdir()),
    'coder-uninstall-' + randomUUID(),
  )
  let child

  mkdirSync(staging, { mode: 0o700 })

  try {
    for (const name of [
      'uninstall-core.mjs',
      'uninstall-platform.mjs',
      'uninstall-server.mjs',
      'uninstall-windows.ps1',
      'uninstall-worker.mjs',
      'agent-startup-mac.mjs',
      'linux-proxy.mjs',
    ]) {
      copyFileSync(join(workspace, 'scripts', name), join(staging, name))
    }

    for (const [source, target] of [
      ['uninstall.html', 'index.html'],
      ['uninstall.js', 'uninstall.js'],
      ['installer.css', 'installer.css'],
      ['theme.js', 'theme.js'],
    ]) {
      copyFileSync(
        join(workspace, 'scripts/installer', source),
        join(staging, target),
      )
    }
    const runtime = join(
      staging,
      process.platform === 'win32' ? 'node.exe' : 'node',
    )

    copyFileSync(process.execPath, runtime)

    chmodSync(runtime, 0o700)

    writeFileSync(join(staging, 'plan.json'), JSON.stringify(plan), {
      mode: 0o600,
    })
    const log = openSync(join(staging, 'launcher.log'), 'a', 0o600)

    if (options.gateway && options.systemd) {
      await promisify(execFile)(
        'systemd-run',
        [
          '--user',
          '--quiet',
          '--collect',
          '--unit=coder-web-' + randomUUID(),
          '--property=Type=exec',
          '--property=UMask=0077',
          '--working-directory=' + dirname(staging),
          '--property=StandardOutput=append:' + join(staging, 'launcher.log'),
          '--property=StandardError=append:' + join(staging, 'launcher.log'),
          '--',
          runtime,
          join(staging, 'uninstall-server.mjs'),
          '--no-browser',
        ],
        { timeout: 15000 },
      )
    } else {
      child = spawn(
        runtime,
        [
          join(staging, 'uninstall-server.mjs'),
          ...(options.openBrowser === false ? ['--no-browser'] : []),
          ...(options.elevateWindows === false ? ['--no-elevation'] : []),
        ],
        {
          cwd: dirname(staging),
          detached: true,
          windowsHide: true,
          stdio: ['ignore', log, log],
        },
      )
    }

    closeSync(log)

    child?.unref()
    let failure

    child?.on('error', (error) => {
      failure = error
    })

    for (let attempt = 0; attempt < 200; attempt++) {
      if (existsSync(join(staging, 'ready.json'))) {
        return {
          staging,
          ...JSON.parse(readFileSync(join(staging, 'ready.json'), 'utf8')),
        }
      }

      if (failure) {
        throw failure
      }

      if (child && child.exitCode !== null) {
        throw new Error(
          '卸载界面未能启动：' +
            readFileSync(join(staging, 'launcher.log'), 'utf8'),
        )
      }

      await new Promise((ready) => setTimeout(ready, 100))
    }

    throw new Error('卸载界面启动超时，请重试。')
  } catch (error) {
    child?.kill()

    cleanUninstallStaging(staging)

    throw error
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await prepareUninstaller(undefined, undefined, {
    openBrowser: !process.argv.includes('--no-browser'),
  })
}
