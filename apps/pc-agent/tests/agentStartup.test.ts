import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  existsSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import type { RemoteMessage } from '@coder/protocol/remote'

/** Send a single authenticated test request while ignoring unrelated status broadcasts.
 * @param socket Isolated test connection.
 * @param action Requested gateway operation.
 * @param payload Public test parameters.
 */
function request(socket: WebSocket, action: string, payload: unknown = {}) {
  const requestId = action

  return new Promise<RemoteMessage>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('message', receive)

      reject(new Error('隔离启动测试请求超时'))
    }, 3000)
    /** Resolve only the matching reply.
     * @param raw Test gateway's JSON message.
     */
    function receive(raw: Buffer) {
      const message = JSON.parse(raw.toString()) as RemoteMessage

      if (message.requestId !== requestId) {
        return
      }

      clearTimeout(timer)

      socket.off('message', receive)

      resolve(message)
    }

    socket.on('message', receive)

    socket.send(
      JSON.stringify({
        version: 1,
        type: 'request',
        requestId,
        action,
        payload,
      }),
    )
  })
}

for (const [missingCli, provider, prefix] of [
  [false, 'codex'],
  [true, 'codex'],
  [false, 'codex2'],
  [false, 'codex3'],
  [false, 'gemini', 'GEMINI'],
  [false, 'deepseek', 'DEEPCODE'],
  [false, 'grok', 'GROK'],
] as const) {
  test(`真实 ${provider} Agent 在${missingCli ? '新电脑未安装 CLI 且无原配置' : '指定 CLI 无法启动'}时保持认证网关与设置在线`, async (context) => {
    const temporary = mkdtempSync(join(tmpdir(), 'coder-agent-startup-'))
    const desktop = join(temporary, 'desktop')
    const projects = join(temporary, 'projects.json')
    const home = join(temporary, 'agent-data')

    writeFileSync(projects, '[]')

    mkdirSync(desktop)
    const reservation = createServer()

    reservation.listen(0, '127.0.0.1')

    await once(reservation, 'listening')
    const port = (reservation.address() as { port: number }).port

    await new Promise<void>((resolve) => reservation.close(() => resolve()))
    const root = fileURLToPath(new URL('../../../', import.meta.url))
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        prefix
          ? `apps/pc-agent/src/${provider}/main.ts`
          : 'apps/pc-agent/src/main.ts',
      ],
      {
        cwd: root,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          ...(prefix && {
            [prefix + '_AGENT_PORT']: String(port),
            [prefix + '_AGENT_TOKEN']: 'boot-test-only-token',
            [prefix + '_AGENT_HOME']: home,
            [prefix + '_AGENT_CLI_HOME']: join(temporary, 'cli'),
            [prefix + '_PROJECTS_FILE']: projects,
            [prefix + '_BIN']: join(temporary, 'intentionally-missing.exe'),
            [prefix + '_RELAY_URL']: '',
            [prefix + '_RELAY_SECRET']: '',
          }),
          AGENT_MANAGED_CHILD:
            provider === 'codex2' || provider === 'codex3' ? '1' : '0',
          CODER_CONFIG_DIR: join(temporary, 'private'),
          CODER_CODEX_HOME: join(temporary, 'agent'),
          CODER_CODEX2_HOME: join(temporary, 'agent2'),
          CODER_CODEX3_HOME: join(temporary, 'agent3'),
          CODER_CODEX_PROFILE: provider,
          CODER_DESKTOP_HOME: desktop,
          CODER_HISTORY_SYNC_SECONDS: '0',
          CODEX_BIN: missingCli
            ? ''
            : join(temporary, 'intentionally-missing.exe'),
          ...(missingCli
            ? { PATH: join(temporary, 'empty-path'), LOCALAPPDATA: temporary }
            : {}),
          AGENT_PORT: String(port),
          AGENT_TOKEN: 'boot-test-only-token',
          AGENT_MANAGED_CLIS: '0',
          RELAY_URL: 'ws://127.0.0.1:1',
          RELAY_SECRET:
            provider === 'codex2' || provider === 'codex3'
              ? ''
              : 'isolated-test-only-secret-32-characters',
          SMTP_HOST: '',
          SMTP_USER: '',
          SMTP_PASS: '',
          SMTP_TO: '',
        },
      },
    )

    context.after(async () => {
      if (child.exitCode === null) {
        child.kill()

        await once(child, 'exit')
      }

      rmSync(temporary, { recursive: true, force: true, maxRetries: 3 })
    })

    child.stdout.setEncoding('utf8')

    child.stderr.setEncoding('utf8')
    // Capture no output in test reports; the child uses only isolated dummy credentials.
    let diagnostics = ''

    child.stderr.on('data', (chunk: string) => {
      diagnostics += chunk
    })

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('隔离 Agent 未监听')),
        8000,
      )

      child.stdout.on('data', (chunk: string) => {
        if (chunk.includes('PC Agent ready:')) {
          clearTimeout(timer)

          resolve()
        }
      })

      child.once('error', reject)

      child.once('exit', () => {
        clearTimeout(timer)

        reject(new Error('Codex 启动失败错误地关闭了 Agent：' + diagnostics))
      })
    })
    const socket = new WebSocket('ws://127.0.0.1:' + port)

    context.after(() => socket.terminate())

    try {
      await once(socket, 'open')
    } catch {
      throw new Error('隔离 Agent 连接失败: ' + diagnostics)
    }

    assert.equal(
      (await request(socket, 'device.auth', { token: 'boot-test-only-token' }))
        .error,
      undefined,
    )
    const status = await request(socket, 'device.status')

    assert.equal(status.error, undefined)

    assert.equal((status.payload as { online: boolean }).online, false)

    assert.equal(
      (status.payload as { cliProvider: string }).cliProvider,
      provider,
    )

    assert.ok(
      (status.payload as { capabilities: string[] }).capabilities.includes(
        'settings.status',
      ),
    )
    const settings = await request(socket, 'settings.status')

    assert.equal(settings.error, undefined)

    if (provider === 'codex') {
      const projects = await request(socket, 'project.list')

      assert.equal(projects.error, undefined)

      assert.deepEqual(projects.payload, [])

      assert.ok(
        (status.payload as { capabilities: string[] }).capabilities.includes(
          'workspace.unified',
        ),
      )
    } else {
      assert.deepEqual(
        (status.payload as { cliProviders: string[] }).cliProviders,
        [provider],
      )
    }

    assert.equal(child.exitCode, null)

    if (prefix) {
      assert.ok(existsSync(join(home, 'agent.lock')))
    }
  })
}
