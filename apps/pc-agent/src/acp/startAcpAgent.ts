import { randomBytes } from 'node:crypto'
import { installActivityDiagnostics } from '../services/ActivityDiagnostics'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { loadAgentEnvironment, loadConfig } from '../config/loader'
import { agentProjectsFile } from '../../../../config/local.mjs'
import { ProjectRegistry, type ProjectConfig } from '../project/ProjectRegistry'
import { AttachmentStore } from '../services/AttachmentStore'
import { ComputerBattery } from '../services/ComputerBattery'
import {
  ComputerTemperature,
  temperaturePolicy,
} from '../services/ComputerTemperature'
import { RelayBridge, relayOptions } from '../websocket/RelayBridge'
import { AcpSessions } from './AcpSessions'
import { AcpRuntime } from './AcpRuntime'
import { ProviderGateway } from '../websocket/ProviderGateway'
import { acquireAcpLock } from './AcpAgentLock'

import type { AcpConfiguration } from './types'
import type { AcpServices, RuntimeAdapter } from './AcpRuntime'

interface AgentOptions<T extends AcpConfiguration> {
  provider: 'gemini' | 'grok' | 'deepseek'
  label: string
  checkLogin: boolean
  configure: (
    environment: NodeJS.ProcessEnv,
    token: string,
    requireBinary: boolean,
  ) => T
  connect: (
    configuration: T,
    sessions: AcpSessions,
  ) => {
    adapter: RuntimeAdapter
    services: Pick<AcpServices, 'authentication' | 'usage'>
    close?: () => void
  }
  reportFailure: (message: string) => void
}

/** 统一处理启动失败，服务尚未就绪时向父进程返回非零退出码。
 * @param options 当前接入的配置、适配器和登录策略。
 */
export function startAcpAgent<T extends AcpConfiguration>(
  options: AgentOptions<T>,
) {
  bootstrap(options).catch((cause) => {
    console.error(
      options.label + ' 代理启动失败：',
      cause instanceof Error ? cause.message : String(cause),
    )

    process.exitCode = 1
  })
}

/** 在授权及获取目录锁之后启动网关，再初始化命令行。
 * @param options 当前接入的配置与服务工厂。
 */
async function bootstrap<T extends AcpConfiguration>(options: AgentOptions<T>) {
  const { provider, label } = options
  const prefix = provider === 'deepseek' ? 'DEEPCODE' : provider.toUpperCase()

  loadAgentEnvironment()

  loadAgentEnvironment(
    new URL('../../.env.' + provider + '.local', import.meta.url),
  )

  installActivityDiagnostics()
  const configuration = options.configure(
    process.env,
    process.env.AGENT_TOKEN || randomBytes(18).toString('hex'),
    false,
  )

  const relayConfiguration = relayOptions(
    {
      RELAY_URL: process.env[prefix + '_RELAY_URL'],
      RELAY_SECRET: process.env[prefix + '_RELAY_SECRET'],
      RELAY_DEVICE_ID:
        process.env[prefix + '_RELAY_DEVICE_ID'] || 'my-pc-' + provider,
    },
    configuration.port,
  )

  const projects = loadConfig<ProjectConfig[]>(
    process.env[prefix + '_PROJECTS_FILE'] || agentProjectsFile(),
  )

  if (!Array.isArray(projects)) {
    throw new Error(label + ' 初始项目配置必须是数组')
  }

  mkdirSync(configuration.cliDirectory, { recursive: true })
  const releaseLock = acquireAcpLock(configuration.dataDirectory)

  process.once('exit', releaseLock)
  const registry = new ProjectRegistry(
    projects,
    join(configuration.dataDirectory, 'projects.json'),
  )
  const sessions = new AcpSessions(
    join(configuration.dataDirectory, 'sessions'),
    label,
  )
  const { adapter, services, close } = options.connect(configuration, sessions)
  const attachments = new AttachmentStore(
    join(configuration.dataDirectory, 'attachments'),
  )
  const gateway = new ProviderGateway(
    configuration.port,
    configuration.token,
    provider,
    {},
  )
  const battery = new ComputerBattery((snapshot) =>
    gateway.broadcast('device.battery.changed', snapshot),
  )
  const temperature = new ComputerTemperature(
    (snapshot) => gateway.broadcast('device.temperature.changed', snapshot),
    undefined,
    temperaturePolicy(process.env),
  )
  const runtime = new AcpRuntime(adapter, registry, gateway, attachments, {
    ...services,
    queuePath: join(configuration.dataDirectory, 'queue.json'),
    battery,
    temperature,
  })
  const relay = relayConfiguration
    ? new RelayBridge(relayConfiguration)
    : undefined
  let stopped = false

  /** 停止本模块拥有的设备采集、传输和 CLI 任务。 */
  function shutdown() {
    if (stopped) {
      return
    }

    stopped = true

    battery.stop()

    temperature.stop()

    relay?.stop()

    close?.()

    runtime.close()

    gateway.close()
  }

  gateway.listen((message, client) =>
    gateway.handle(message, client, (request, phone) =>
      runtime.handle(request, phone),
    ),
  )

  // 父代理退出后，独立子服务也应退出，不留下配置目录的写锁。
  if (process.send) {
    process.once('disconnect', shutdown)
  }

  try {
    await gateway.ready()
  } catch (cause) {
    shutdown()

    throw cause
  }

  if (stopped) {
    return
  }

  process.send?.({ type: 'cli.ready' })

  process.once('SIGINT', shutdown)

  process.once('SIGTERM', shutdown)

  battery.start()

  temperature.start()

  relay?.on('status', ({ message }) =>
    console.log('[' + provider + ' relay]', message),
  )

  relay?.start()

  console.log(label + ' PC Agent ready: ws://127.0.0.1:' + configuration.port)

  console.log('电脑连接口令: ' + configuration.token)

  console.log(
    (provider === 'deepseek' ? 'Deep Code CLI' : label) +
      ' 独立 HOME: ' +
      configuration.cliDirectory,
  )

  try {
    const state = options.checkLogin
      ? await services.authentication?.read()
      : undefined

    if (!state || state.state === 'authenticated') {
      await runtime.initialize()
    } else {
      runtime.setOnline(false, state.message || '请登录 ' + label)
    }
  } catch (cause) {
    const message =
      label +
      ' 初始化失败：' +
      (cause instanceof Error ? cause.message : String(cause))

    runtime.setOnline(false, message)

    options.reportFailure(message)
  }
}
