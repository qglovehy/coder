import { randomBytes } from 'node:crypto'
import { installActivityDiagnostics } from '../services/ActivityDiagnostics'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { loadAgentEnvironment, loadConfig } from '../config/loader'
import { agentProjectsFile } from '../../../../config/local.mjs'
import { CliGateway } from './CliGateway'
import { RelayBridge, relayOptions } from '../websocket/RelayBridge'
import { ProjectRegistry, type ProjectConfig } from '../project/ProjectRegistry'
import { AttachmentStore } from '../services/AttachmentStore'
import { ComputerBattery } from '../services/ComputerBattery'
import {
  ComputerTemperature,
  temperaturePolicy,
} from '../services/ComputerTemperature'
import { BatteryMail } from '../services/BatteryMail'
import { TemperatureMail } from '../services/TemperatureMail'
import { claudeConfiguration } from './config'
import { ClaudeSessions } from './ClaudeSessions'
import { ClaudeAdapter } from './ClaudeAdapter'
import { ClaudeRuntime } from './ClaudeRuntime'
import { acquireClaudeLock } from './ClaudeAgentLock'
import { ClaudeAuthentication } from './ClaudeAuthentication'

/** Start the independent Claude agent; the original Codex entry point is untouched. */
async function bootstrapClaude() {
  loadAgentEnvironment()

  loadAgentEnvironment(new URL('../../.env.claude.local', import.meta.url))

  installActivityDiagnostics()
  const sharedToken =
    process.env.AGENT_TOKEN ||
    process.env.CLAUDE_AGENT_TOKEN ||
    randomBytes(18).toString('hex')
  const configuration = claudeConfiguration(
    { ...process.env, CLAUDE_AGENT_TOKEN: sharedToken },
    sharedToken,
    false,
  )

  const codexUrl =
    process.env.CLAUDE_CODEX_URL ||
    'ws://127.0.0.1:' + (process.env.AGENT_PORT || '8787')
  const codexAddress = new URL(codexUrl)

  if (
    codexAddress.protocol !== 'ws:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(codexAddress.hostname) ||
    codexAddress.username ||
    codexAddress.password ||
    codexAddress.search ||
    codexAddress.hash ||
    codexAddress.port === String(configuration.port)
  ) {
    throw new Error('CLAUDE_CODEX_URL 必须是不同端口的本机 Codex 代理地址')
  }
  const relayConfiguration = relayOptions(
    {
      RELAY_URL: process.env.CLAUDE_RELAY_URL,
      RELAY_SECRET: process.env.CLAUDE_RELAY_SECRET,
      RELAY_DEVICE_ID: process.env.CLAUDE_RELAY_DEVICE_ID || 'my-pc-claude',
    },
    configuration.port,
  )
  const projects = loadConfig<ProjectConfig[]>(
    process.env.CLAUDE_PROJECTS_FILE || agentProjectsFile(),
  )

  if (!Array.isArray(projects)) {
    throw new Error('Claude 初始项目配置必须是数组')
  }

  mkdirSync(configuration.dataDirectory, { recursive: true })
  const releaseLock = acquireClaudeLock(configuration.dataDirectory)

  process.once('exit', () => {
    try {
      releaseLock()
    } catch (cause) {
      console.error(
        'Claude 代理锁释放失败：',
        cause instanceof Error ? cause.message : String(cause),
      )
    }
  })

  mkdirSync(configuration.cliDirectory, { recursive: true })
  const registry = new ProjectRegistry(
    projects,
    join(configuration.dataDirectory, 'projects.json'),
  )
  const sessions = new ClaudeSessions(
    join(configuration.dataDirectory, 'sessions'),
  )
  const adapter = new ClaudeAdapter(configuration, sessions)
  const authentication = process.env.CODER_API_CONNECTION_ID
    ? undefined
    : new ClaudeAuthentication(configuration)
  const attachments = new AttachmentStore(
    join(configuration.dataDirectory, 'attachments'),
  )
  const gateway = new CliGateway(
    configuration.port,
    configuration.token,
    codexUrl,
  )
  const batteryMail =
    process.env.AGENT_MANAGED_CHILD === '1' ? undefined : new BatteryMail()
  const temperatureMail =
    process.env.AGENT_MANAGED_CHILD === '1' ? undefined : new TemperatureMail()
  const battery = new ComputerBattery((snapshot) => {
    gateway.broadcast('device.battery.changed', snapshot)

    void batteryMail?.observe(snapshot).catch(() =>
      gateway.broadcast('notification.email', {
        status: 'failed',
        message: '电脑电量邮件提醒失败',
      }),
    )
  })
  const temperature = new ComputerTemperature(
    (snapshot) => {
      gateway.broadcast('device.temperature.changed', snapshot)

      void temperatureMail?.observe(snapshot).catch(() =>
        gateway.broadcast('notification.email', {
          status: 'failed',
          message: '电脑温度邮件提醒失败',
        }),
      )
    },
    undefined,
    temperaturePolicy(process.env),
  )
  let runtime: ClaudeRuntime

  try {
    runtime = new ClaudeRuntime(adapter, registry, gateway, attachments, {
      queuePath: join(configuration.dataDirectory, 'prompt-queue.json'),
      cliDirectory: configuration.cliDirectory,
      battery,
      temperature,
      authentication,
    })
  } catch (cause) {
    adapter.close()

    attachments.close()

    gateway.close()

    throw cause
  }

  const relay = relayConfiguration
    ? new RelayBridge(relayConfiguration)
    : undefined

  /** Close this agent's own services and CLI children. */
  function shutdown() {
    authentication?.close()

    battery.stop()

    temperature.stop()

    relay?.stop()

    runtime.close()

    gateway.close()
  }

  gateway.listen((message, client) =>
    gateway.handle(message, client, (request, phone) =>
      runtime.handle(request, phone),
    ),
  )

  try {
    await gateway.ready()
  } catch (cause) {
    shutdown()

    throw cause
  }

  process.send?.({ type: 'cli.ready' })

  if (process.send) {
    process.once('disconnect', shutdown)
  }

  process.once('SIGINT', shutdown)

  process.once('SIGTERM', shutdown)

  battery.start()

  temperature.start()

  relay?.on('status', ({ message }) => console.log('[claude relay]', message))

  relay?.start()

  console.log('Claude PC Agent ready: ws://127.0.0.1:' + configuration.port)

  console.log('Claude CLI 配置目录: ' + configuration.cliDirectory)

  try {
    if (
      authentication &&
      (await authentication.read()).state !== 'authenticated'
    ) {
      runtime.setOnline(false, '请先登录 Claude')

      return
    }

    await adapter.initialize(configuration.cliDirectory)

    runtime.setOnline(true)
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)

    runtime.setOnline(false, 'Claude 初始化失败：' + message)

    console.error('Claude 初始化失败，电脑状态服务继续运行：', message)
  }
}

bootstrapClaude().catch((cause) => {
  console.error(
    'Claude 代理启动失败：',
    cause instanceof Error ? cause.message : String(cause),
  )

  process.exitCode = 1
})
