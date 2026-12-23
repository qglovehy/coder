import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import type { AgentStartupStatus } from '@coder/protocol/agentStartup'
import type { RemoteMessage } from '@coder/protocol/remote'
import { agentRestartEnvironment } from '../src/services/AgentRestart'
import { AgentStartup } from '../src/services/AgentStartup'
import { CliUpdates } from '../src/services/CliUpdates'
import { ProviderGateway } from '../src/websocket/ProviderGateway'
import {
  migrateStoppedStorage,
  prepareStorageMigration,
  storageStatus,
} from '../src/services/storageMigration.mjs'

test('重启释放配置继承值，保留不同的显式外部环境覆盖', () => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-restart-env-'))
  const file = join(directory, 'agent.env')

  writeFileSync(file, 'CODEX_BIN=./tools/old.exe\nAGENT_PORT=8787\n')
  const source = {
    CODEX_BIN: './tools/old.exe',
    AGENT_PORT: '9999',
    OTHER: 'keep',
  }

  assert.deepEqual(agentRestartEnvironment(source, file), {
    AGENT_PORT: '9999',
    OTHER: 'keep',
  })

  assert.equal(source.CODEX_BIN, './tools/old.exe')
})

for (const platform of ['native', 'linux']) {
  test(
    platform + ' 真实接替进程等待原进程退出，合并重复请求并重新读取配置',
    { timeout: 15000 },
    async (context) => {
      const directory = mkdtempSync(join(tmpdir(), 'coder-restart-process-'))

      writeFileSync(
        join(directory, 'agent.env'),
        'RESTART_TEST_VALUE=before\nCODEX_BIN=' +
          JSON.stringify(
            join(directory, 'previous-codex.exe').replaceAll('\\', '/'),
          ) +
          '\n',
      )
      const child = spawn(
        process.execPath,
        [
          '--import',
          'tsx',
          fileURLToPath(
            new URL('./fixtures/restarting-agent.ts', import.meta.url),
          ),
        ],
        {
          cwd: fileURLToPath(new URL('../../../', import.meta.url)),
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
          env: {
            ...process.env,
            RESTART_TEST_DIRECTORY: directory,
            RESTART_TEST_VALUE: 'before',
            CODEX_BIN: join(directory, 'inherited-old-codex.exe'),
            RESTART_TEST_PLATFORM: platform,
          },
        },
      )
      let replacementPid = 0

      context.after(() => {
        if (child.exitCode === null) {
          child.kill()
        }

        if (replacementPid) {
          process.kill(replacementPid)
        }
      })
      let diagnostics = ''

      child.stderr.on('data', (chunk) => {
        diagnostics += chunk.toString()
      })
      const [exitCode] = await once(child, 'exit')

      assert.equal(exitCode, 0, diagnostics)
      const file = join(directory, 'replacement.json')
      const deadline = Date.now() + 5000

      while (!existsSync(file) && Date.now() < deadline) {
        await delay(50)
      }

      assert.ok(
        existsSync(file),
        existsSync(join(directory, 'logs/agent-restart.log'))
          ? readFileSync(join(directory, 'logs/agent-restart.log'), 'utf8')
          : diagnostics,
      )
      const replacement = JSON.parse(readFileSync(file, 'utf8'))

      replacementPid = replacement.pid

      assert.notEqual(replacementPid, child.pid)

      assert.equal(replacement.previousPid, child.pid)

      assert.equal(replacement.value, 'after')

      assert.equal(
        JSON.parse(readFileSync(join(directory, 'original.json'), 'utf8'))
          .binary,
        join(directory, 'previous-codex.exe').replaceAll('\\', '/'),
      )

      assert.equal(
        replacement.binary,
        join(directory, 'latest-codex.exe').replaceAll('\\', '/'),
      )

      assert.throws(() => process.kill(child.pid!, 0))
    },
  )
}

const startupState: AgentStartupStatus = {
  supported: true,
  enabled: false,
  busy: false,
  mode: 'boot',
  message: '开机后自动启动，无需登录或解锁 Windows。',
  error: '',
}

test(
  '确认删除后等原代理退出并释放文件，再删除旧目录并恢复新代理',
  { timeout: 25000 },
  async (context) => {
    const root = mkdtempSync(join(tmpdir(), 'coder-restart-delete-'))
    const original = join(root, '.coder')
    const target = join(root, 'new')

    mkdirSync(join(original, 'logs'), { recursive: true })

    mkdirSync(target)

    writeFileSync(
      join(original, 'logs', 'retained.log'),
      'held open by the old agent',
    )

    const plan = await prepareStorageMigration(target, original)
    const migration = await migrateStoppedStorage(plan)

    assert.equal(migration.status, 'completed', migration.message)

    writeFileSync(join(plan.target, 'agent.env'), 'RESTART_TEST_VALUE=before\n')

    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        fileURLToPath(
          new URL('./fixtures/restarting-agent.ts', import.meta.url),
        ),
      ],
      {
        cwd: fileURLToPath(new URL('../../../', import.meta.url)),
        windowsHide: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          CODER_CONFIG_DIR: original,
          RESTART_TEST_DIRECTORY: plan.target,
          RESTART_TEST_BACKUP: original,
          RESTART_TEST_BACKUP_ID: plan.id,
        },
      },
    )
    const report = join(plan.target, 'replacement.json')

    context.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit')

        child.kill()

        await exited
      }

      if (existsSync(report)) {
        const pid = JSON.parse(readFileSync(report, 'utf8')).pid

        process.kill(pid)
      }

      rmSync(root, {
        recursive: true,
        force: true,
        maxRetries: 8,
        retryDelay: 150,
      })
    })

    assert.deepEqual(await once(child, 'exit'), [0, null])

    const deadline = Date.now() + 7000

    while (!existsSync(report) && Date.now() < deadline) {
      await delay(50)
    }

    assert.equal(JSON.parse(readFileSync(report, 'utf8')).backupRetained, false)

    assert.equal(
      (await storageStatus(original)).last?.deletion?.status,
      'completed',
    )

    assert.equal(existsSync(join(plan.target, 'agent.env')), true)

    assert.equal(existsSync(join(plan.target, 'logs', 'retained.log')), false)
  },
)

test('启用自启动后立即补齐服务，准备期间保持 busy，失败保留已开启状态；关闭不停止服务', async () => {
  let enabled = false
  let starts = 0
  let finish!: () => void
  let fail = false
  const startup = new AgentStartup(
    async (action) => {
      if (action !== 'status') {
        enabled = action === 'enable'
      }

      return JSON.stringify({ ...startupState, enabled })
    },
    'win32',
    async () => {
      starts++

      if (fail) {
        throw new Error('网页服务启动失败')
      }

      await new Promise<void>((resolve) => {
        finish = resolve
      })
    },
  )

  await startup.set(true)

  await delay(0)

  assert.equal(starts, 1)

  assert.equal((await startup.status()).enabled, true)

  assert.equal(startup.busy, true)

  finish()

  await delay(0)

  assert.equal(startup.busy, false)

  await startup.set(false)

  await delay(0)

  assert.equal(starts, 1)

  fail = true

  await startup.set(true)

  await delay(0)
  const state = await startup.status()

  assert.equal(state.enabled, true)

  assert.equal(state.busy, false)

  assert.match(state.error, new RegExp('自启动已开启.*网页服务启动失败'))
})

test('自启动后台修改不提前显示成功，拒绝重复提交并保留失败信息', async () => {
  let finish!: (output: string) => void
  const calls: string[] = []
  const startup = new AgentStartup(
    async (action) => {
      calls.push(action)

      if (action === 'status') {
        return JSON.stringify(startupState)
      }

      return new Promise<string>((resolve) => {
        finish = resolve
      })
    },
    'win32',
    async () => {},
  )

  await startup.status()

  await assert.rejects(startup.set('true'), new RegExp('布尔'))
  const pending = await startup.set(true)

  assert.equal(pending.busy, true)

  assert.equal(pending.enabled, false)

  await assert.rejects(startup.set(false), new RegExp('正在处理'))

  assert.equal((await startup.status()).busy, true)

  assert.deepEqual(calls, ['status', 'enable'])

  finish(JSON.stringify({ ...startupState, enabled: true }))

  await delay(0)

  assert.equal(startup.busy, false)
  const failure = new AgentStartup(
    async (action) => {
      if (action === 'status') {
        return JSON.stringify(startupState)
      }

      throw new Error('denied')
    },
    'win32',
    async () => {},
  )

  await failure.set(true)

  await delay(0)
  const failed = await failure.status()

  assert.equal(failed.enabled, false)

  assert.equal(failed.busy, false)

  assert.match(failed.error, new RegExp('无法修改自启动'))
})

test('重启仅允许认证连接，准备失败可重试，CLI 更新期间拒绝重启', async (context) => {
  let attempts = 0
  const gateway = new ProviderGateway(
    0,
    'restart-test-only',
    'codex',
    {},
    undefined,
    async () => {
      attempts++

      throw new Error('fixture preparation failed')
    },
  )

  gateway.listen((message, client) =>
    gateway.handle(message, client, async () => ({ capabilities: [] })),
  )

  await gateway.ready()
  const socket = new WebSocket('ws://127.0.0.1:' + gateway.port)

  context.after(() => {
    socket.terminate()

    gateway.close()
  })

  await once(socket, 'open')
  const reply = once(socket, 'message')

  socket.send(
    JSON.stringify({
      version: 1,
      type: 'request',
      requestId: 'unauthorized',
      action: 'device.restart',
      payload: {},
    }),
  )
  const unauthorized = JSON.parse((await reply)[0].toString()) as RemoteMessage

  assert.match(unauthorized.error?.message || '', new RegExp('先输入连接口令'))

  assert.equal(attempts, 0)
  const client = {
    socket,
    authenticated: true,
    threads: new Set<string>(),
    alive: true,
  }
  const message: RemoteMessage = {
    version: 1,
    type: 'request',
    action: 'device.restart',
    payload: {},
  }

  await assert.rejects(
    gateway.handle(message, client, async () => ({})),
    new RegExp('preparation failed'),
  )

  await assert.rejects(
    gateway.handle(message, client, async () => ({})),
    new RegExp('preparation failed'),
  )

  assert.equal(attempts, 2)

  context.mock.method(CliUpdates.prototype, 'status', () => [
    {
      provider: 'codex',
      installed: true,
      current: '1.0.0',
      latest: '2.0.0',
      updating: true,
      available: true,
      restartRequired: false,
      error: '',
    },
  ])

  await assert.rejects(
    gateway.handle(message, client, async () => ({})),
    new RegExp('正在更新'),
  )

  assert.equal(attempts, 2)
})

test('迟到的自启动查询不能覆盖刚完成的系统修改', async () => {
  let finish!: (output: string) => void
  const startup = new AgentStartup(
    async (action) => {
      if (action === 'status') {
        return new Promise<string>((resolve) => {
          finish = resolve
        })
      }

      return JSON.stringify({ ...startupState, enabled: true })
    },
    'win32',
    async () => {},
  )
  const oldQuery = startup.status()

  await startup.set(true)

  await delay(0)

  finish(JSON.stringify(startupState))

  assert.equal((await oldQuery).enabled, true)
})

test('macOS 自启动使用实际系统状态，启用后启动服务并显示磁盘解锁限制', async () => {
  let enabled = false
  let starts = 0
  const startup = new AgentStartup(
    async (action) => {
      if (action !== 'status') {
        enabled = action === 'enable'
      }

      return JSON.stringify({
        ...startupState,
        enabled,
        message: '开机运行代理和网页；开启 FileVault 时须先解锁磁盘。',
      })
    },
    'darwin',
    async () => {
      starts++
    },
  )

  assert.equal((await startup.status()).supported, true)

  await startup.set(true)

  await delay(0)

  assert.equal((await startup.status()).enabled, true)

  assert.match((await startup.status()).message, new RegExp('FileVault'))

  assert.equal(starts, 1)

  await startup.set(false)

  await delay(0)

  assert.equal((await startup.status()).enabled, false)

  assert.equal(starts, 1)
})

test('系统返回的旧开机任务修复提示不会被空的缓存错误覆盖', async () => {
  let needsUpdate = true
  const startup = new AgentStartup(
    async () =>
      JSON.stringify({
        ...startupState,
        enabled: true,
        error: needsUpdate
          ? '开机任务需要更新，请重试启动服务，以支持 Windows 快速启动。'
          : '',
      }),
    'win32',
    async () => {},
  )

  assert.match((await startup.status()).error, new RegExp('Windows 快速启动'))

  needsUpdate = false

  assert.equal((await startup.status()).error, '')
})
