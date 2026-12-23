import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout } from 'node:timers/promises'
import { windowsEnvironment } from '../uninstall-platform.mjs'

test(
  '原生卸载完整链路删除隔离安装及配置，回传真实结果并清理独立 Node',
  { skip: process.platform !== 'win32', timeout: 120000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'coder-native-uninstall-test-'))
    const workspace = join(root, '中文 App With Spaces')
    const configuration = join(root, 'private')
    const scripts = join(workspace, 'scripts')
    const sessionFile = join(root, 'test-session.json')
    let session

    try {
      for (const directory of [
        join(scripts, 'installer'),
        join(workspace, 'runtime/node'),
        configuration,
        join(root, 'desktop'),
        join(root, 'startup'),
      ]) {
        await mkdir(directory, { recursive: true })
      }

      for (const name of [
        'uninstall-core.mjs',
        'uninstall-platform.mjs',
        'uninstall-server.mjs',
        'uninstall-windows.ps1',
        'uninstall-worker.mjs',
        'agent-startup-mac.mjs',
        'linux-proxy.mjs',
        'installer/uninstall.html',
        'installer/uninstall.js',
        'installer/installer.css',
        'installer/theme.js',
      ]) {
        await copyFile(
          new URL('../' + name, import.meta.url),
          join(scripts, name),
        )
      }

      await copyFile(process.execPath, join(workspace, 'runtime/node/node.exe'))

      await writeFile(join(workspace, 'package.json'), '{"name":"coder"}')

      await writeFile(join(workspace, 'Start-CodeR.vbs'), '')

      await writeFile(join(workspace, 'Start-CodeR.command'), '#!/bin/bash\n')

      await writeFile(join(scripts, 'delivery-files.json'), '[]')

      await writeFile(join(configuration, 'fixture.txt'), 'isolated-only')

      await writeFile(
        join(scripts, 'windows-native-uninstall.mjs'),
        `import { writeFileSync } from 'node:fs'
import { prepareUninstaller } from ${JSON.stringify(new URL('../uninstall.mjs', import.meta.url).href)}
import { prepareNativeUninstall } from ${JSON.stringify(new URL('../windows-native-uninstall.mjs', import.meta.url).href)}
await prepareNativeUninstall(...process.argv.slice(2), async (_workspace, directory, options) => {
  const session = await prepareUninstaller(${JSON.stringify(workspace)}, directory, {
    ...options,
    systemDirectories: ${JSON.stringify({ desktop: join(root, 'desktop'), startup: join(root, 'startup') })},
  })
  writeFileSync(${JSON.stringify(sessionFile)}, JSON.stringify(session))
  return session
})
`,
      )

      const worker = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          fileURLToPath(
            new URL('../windows-native-installer.ps1', import.meta.url),
          ),
          '-Action',
          'Uninstall',
          '-Workspace',
          workspace,
          '-KeepConfig',
          '0',
          '-ProgressDirectory',
          root,
          '-CompletionFile',
          join(root, 'completed.txt'),
          '-ResultFile',
          join(root, 'error.txt'),
        ],
        {
          windowsHide: true,
          stdio: 'ignore',
          signal: AbortSignal.timeout(90000),
          env: { ...windowsEnvironment(), CODER_CONFIG_DIR: configuration },
        },
      )
      const [exitCode] = await once(worker, 'exit')

      assert.equal(
        exitCode,
        0,
        existsSync(join(root, 'error.txt'))
          ? await readFile(join(root, 'error.txt'), 'utf16le')
          : 'The native uninstall process must exit successfully',
      )

      assert.equal(
        await readFile(join(root, 'completed.txt'), 'utf16le'),
        '\uFEFF0',
      )

      assert.equal(
        await readFile(join(root, 'coder-progress-status.txt'), 'utf16le'),
        '\uFEFFcompleted',
      )

      assert.equal(
        await readFile(join(root, 'coder-progress-value.txt'), 'utf16le'),
        '\uFEFF100',
      )

      assert.equal(existsSync(workspace), false)

      assert.equal(existsSync(configuration), false)

      session = JSON.parse(await readFile(sessionFile, 'utf8'))

      await fetch(session.origin + '/close', {
        method: 'POST',
        headers: { 'X-CodeR-Uninstall': session.token },
        signal: AbortSignal.timeout(3000),
      })

      for (
        let attempt = 0;
        attempt < 200 && existsSync(session.staging);
        attempt++
      ) {
        await setTimeout(100)
      }

      assert.equal(existsSync(session.staging), false)
    } finally {
      if (!session && existsSync(sessionFile)) {
        session = JSON.parse(await readFile(sessionFile, 'utf8'))
      }

      if (session && existsSync(session.staging)) {
        try {
          await fetch(session.origin + '/close', {
            method: 'POST',
            headers: { 'X-CodeR-Uninstall': session.token },
            signal: AbortSignal.timeout(1000),
          })
        } catch {
          // The one-shot server may already be closing after completion.
        }
      }

      await rm(root, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      })
    }
  },
)
