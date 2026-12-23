import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import {
  mkdtempSync,
  mkdirSync,
  existsSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { WebSocket } from 'ws'

/** 验证已解压的真实混淆包，使用独立配置和不存在的 CLI，不接触真实账号或业务数据。
 * @param workspace 已执行 npm ci --omit=dev 的正式包目录。
 */
export async function smokeReleaseRuntime(workspace) {
  const directory = mkdtempSync(join(tmpdir(), 'coder-release-runtime-test-'))
  const privateDirectory = join(directory, 'private')
  const desktop = join(directory, 'desktop')
  const runtime =
    process.platform === 'win32'
      ? join(workspace, 'runtime/node/node.exe')
      : join(workspace, 'runtime/node-darwin-' + process.arch + '/node')
  const env = {
    ...process.env,
    CODER_CONFIG_DIR: privateDirectory,
    CODER_CODEX_HOME: join(directory, 'cli'),
    CODER_DESKTOP_HOME: desktop,
    CODER_HISTORY_SYNC_SECONDS: '0',
    CODEX_BIN: join(directory, 'intentionally-missing-program'),
    // 安装验证使用隔离的版本命令替身，避免冒烟测试下载真实 Grok。
    GROK_BIN: runtime,
    AGENT_MANAGED_CLIS: '0',
    AGENT_START_VPN: '0',
    RELAY_URL: '',
    RELAY_SECRET: '',
    SMTP_HOST: '',
    SMTP_USER: '',
    SMTP_PASS: '',
    SMTP_TO: '',
  }
  let child
  let socket
  let web

  mkdirSync(desktop)

  try {
    const initialize = JSON.parse(
      execFileSync(
        runtime,
        [join(workspace, 'scripts/first-start-config.mjs'), 'initialize'],
        { cwd: workspace, env, encoding: 'utf8', windowsHide: true },
      ),
    )

    assert.equal(initialize.directory, privateDirectory)

    if (process.platform === 'win32') {
      const progress = join(directory, 'setup-progress.json')
      const environment = Object.fromEntries(
        Object.entries({ ...env, CODEX_BIN: runtime }).filter(
          ([key]) => key.toUpperCase() !== 'PSMODULEPATH',
        ),
      )

      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          join(workspace, 'scripts/first-start.ps1'),
          '-SetupOnly',
          '-SkipKimi',
          '-SkipDeepCode',
          '-NoBrowser',
          '-ProgressFile',
          progress,
        ],
        {
          cwd: workspace,
          env: environment,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 120000,
        },
      )

      assert.equal(
        JSON.parse(readFileSync(progress, 'utf8')).status,
        'completed',
      )
    }
    const connection = JSON.parse(
      execFileSync(
        runtime,
        [join(workspace, 'scripts/first-start-config.mjs'), 'connection'],
        { cwd: workspace, env, encoding: 'utf8', windowsHide: true },
      ),
    )

    assert.ok(connection.token.length >= 32)

    assert.equal(existsSync(join(workspace, 'apps/pc-agent/src')), false)
    const managed = await import(
      pathToFileURL(
        join(workspace, 'apps/pc-agent/app/services/ManagedCliServices.mjs'),
      ).href
    )
    const services = managed.managedCliServices(
      {},
      'fixture-shared-token',
      18701,
    ).services

    for (const service of services.values()) {
      assert.ok(
        service.entry.endsWith('/main.mjs') ||
          service.entry.endsWith('\\main.mjs'),
      )

      assert.ok(existsSync(service.entry))
    }
    const reservation = createServer()

    reservation.listen(0, '127.0.0.1')

    await once(reservation, 'listening')
    const port = reservation.address().port

    await new Promise((ready) => reservation.close(ready))

    child = spawn(runtime, [join(workspace, 'apps/pc-agent/app/main.mjs')], {
      cwd: workspace,
      env: {
        ...env,
        AGENT_PORT: String(port),
        AGENT_TOKEN: 'release-smoke-only-token',
      },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let diagnostics = ''

    child.stderr.on('data', (chunk) => {
      diagnostics = (diagnostics + chunk).slice(-1000)
    })

    await new Promise((ready, reject) => {
      const timer = setTimeout(
        () =>
          reject(new Error('混淆后的代理未能就绪：' + diagnostics.slice(-300))),
        30000,
      )

      child.once('error', reject)

      child.once('exit', (code) => {
        clearTimeout(timer)

        reject(
          new Error(
            '混淆后的代理提前退出：' + code + ' ' + diagnostics.slice(-300),
          ),
        )
      })

      child.stdout.on('data', (chunk) => {
        if (chunk.toString().includes('PC Agent ready:')) {
          clearTimeout(timer)

          ready()
        }
      })
    })

    socket = new WebSocket('ws://127.0.0.1:' + port)

    await once(socket, 'open')

    /** 对隔离网关执行固定的认证或只读状态检查。
     * @param action 测试用公开协议动作。
     * @param payload 测试参数。
     */
    async function request(action, payload = {}) {
      const result = new Promise((ready, reject) => {
        const timer = setTimeout(
          () => reject(new Error('正式包协议请求超时')),
          5000,
        )

        /** 只接收本次协议响应，不把状态广播当作成功。
         * @param raw 网关返回的帧。
         */
        function receive(raw) {
          const message = JSON.parse(raw.toString())

          if (message.requestId === action) {
            clearTimeout(timer)

            socket.off('message', receive)

            ready(message)
          }
        }

        socket.on('message', receive)
      })

      socket.send(
        JSON.stringify({
          version: 1,
          type: 'request',
          requestId: action,
          action,
          payload,
        }),
      )

      return result
    }

    assert.equal(
      (await request('device.auth', { token: 'release-smoke-only-token' }))
        .error,
      undefined,
    )
    const state = await request('settings.status')

    assert.equal(state.error, undefined)

    assert.equal(state.payload.configurationDirectory, privateDirectory)
    const webModule = await import(
      pathToFileURL(join(workspace, 'scripts/release-web.mjs')).href
    )

    web = await webModule.startReleaseWeb({
      workspace,
      port: 0,
      host: '127.0.0.1',
      secret: 'smoke-web-secret',
    })
    const origin = 'http://127.0.0.1:' + web.address().port
    const response = await fetch(origin)

    assert.equal(response.status, 200)

    assert.match(await response.text(), new RegExp('CodeR'))

    assert.equal((await fetch(origin + '/src/main.ts')).status, 404)

    console.log(
      '正式包运行验证通过：首次配置、编译后子服务路径、代理认证、设置读取、正式网页及源码隔离。',
    )
  } finally {
    socket?.terminate()

    if (web) {
      web.closeAllConnections()

      web.close()
    }

    if (child && child.exitCode === null) {
      child.kill()

      await once(child, 'exit')
    }

    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))

    rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    })
  }
}

if (process.argv[2]) {
  await smokeReleaseRuntime(resolve(process.argv[2]))
}
