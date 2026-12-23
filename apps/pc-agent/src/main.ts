import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { homedir, networkInterfaces } from 'node:os'
import { join } from 'node:path'
import {
  isApiProvider,
  type BuiltinCliProvider,
} from '@coder/protocol/apiConnections'
import {
  agentProjectsFile,
  agentLocalProjectsFile,
  privateConfigDirectory,
} from '../../../config/local.mjs'
import { CodexProcess } from './codex/CodexProcess'
import { CodexRpcClient } from './codex/CodexRpcClient'
import { CodexAdapter } from './codex/CodexAdapter'
import { ProviderGateway } from './websocket/ProviderGateway'
import {
  scheduleSoulCleanup,
  closeSoulMemoryIndexes,
} from './services/SoulMemory'
import {
  managedCliServices,
  managedCliStarter,
} from './services/ManagedCliServices'
import { ProjectRegistry } from './project/ProjectRegistry'
import { AgentRuntime } from './services/AgentRuntime'
import { loadAgentEnvironment } from './config/loader'
import { configureAgentCodex } from './config/codex'
import { createDesktopHistorySync } from './services/DesktopHistorySync'
import { DesktopSkills } from './services/DesktopSkills'
import { ComputerBattery } from './services/ComputerBattery'
import { BatteryMail } from './services/BatteryMail'
import {
  ComputerTemperature,
  temperaturePolicy,
} from './services/ComputerTemperature'
import { TemperatureMail } from './services/TemperatureMail'
import { AgentRestart, agentRestartEnvironment } from './services/AgentRestart'
import { SpeechConfiguration } from './services/SpeechConfiguration'
import { ApiConnections } from './api/ApiConnections'
import { installActivityDiagnostics } from './services/ActivityDiagnostics'
import { activityLogs } from './services/ActivityLogs'
import { RelayConfiguration } from './services/RelayConfiguration'
import { CliStartup } from './services/CliStartup'
import { scheduleStorageMaintenance } from '../../../scripts/storage-maintenance.mjs'
import { openDesktopPetWorkbench } from './desktopPet/launcher'

/** 启动电脑代理、Codex 进程和 WebSocket 服务。 */
async function bootstrap() {
  const restartEnvironment = agentRestartEnvironment()

  loadAgentEnvironment()

  installActivityDiagnostics()
  const thermalPolicy = temperaturePolicy(process.env)

  const token = process.env.AGENT_TOKEN || randomBytes(18).toString('hex')
  const port = Number(process.env.AGENT_PORT || 8787)

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('AGENT_PORT 必须是有效端口')
  }

  configureAgentCodex()

  const rpc = new CodexRpcClient()
  const codex = new CodexProcess()
  const projects = JSON.parse(readFileSync(agentProjectsFile(), 'utf8'))
  const registry = new ProjectRegistry(projects, agentLocalProjectsFile())
  const relay =
    process.env.AGENT_MANAGED_CHILD === '1'
      ? undefined
      : new RelayConfiguration(
          port,
          process.env,
          undefined,
          undefined,
          undefined,
          undefined,
          () => {
            delete restartEnvironment.RELAY_SECRET
          },
        )

  rpc.on('protocolError', (error) => {
    console.error(error.message)
  })

  const historySync = createDesktopHistorySync(process.env.CODEX_HOME!)
  const adapter = new CodexAdapter(
    rpc,
    process.env.CODER_API_CONNECTION_ID ||
      ['codex2', 'codex3'].includes(process.env.CODER_CODEX_PROFILE || '')
      ? undefined
      : historySync,
    new DesktopSkills(rpc),
    () => codex.pid,
  )

  const managed = managedCliServices(process.env, token, port)
  const ensureManaged = managedCliStarter(managed.services)
  const api =
    process.env.AGENT_MANAGED_CHILD === '1'
      ? undefined
      : new ApiConnections(process.env, token, port)
  const codexProfile = process.env.CODER_CODEX_PROFILE
  const localProvider =
    codexProfile === 'codex2' || codexProfile === 'codex3'
      ? codexProfile
      : 'codex'
  const cliStartup =
    process.platform === 'linux' && process.env.AGENT_MANAGED_CHILD !== '1'
      ? new CliStartup(
          join(privateConfigDirectory(), 'cli-startup.json'),
          [
            localProvider,
            ...[...managed.services.keys()].filter(
              (provider) => !isApiProvider(provider),
            ),
          ],
          localProvider,
        )
      : undefined
  let preload: BuiltinCliProvider[] = [localProvider]

  try {
    preload = cliStartup?.selected() ?? preload
  } catch (cause) {
    console.warn('CLI 预启动设置读取失败，使用默认配置', cause)
  }
  const deferCodex = Boolean(cliStartup && !preload.includes(localProvider))
  let stopping = false
  let shutdownPending: Promise<void> | undefined
  let stopStorageMaintenance: (() => void) | undefined
  let codexStart: Promise<void> | undefined
  let codexRunning = false

  rpc.on('offline', () => {
    codexRunning = false
  })

  /** 合并主 Codex 的启动请求，复用当前代理的 RPC 和运行时。 */
  function startCodex() {
    if (stopping) {
      return Promise.reject(new Error('电脑代理正在关闭'))
    }

    if (!codexStart) {
      codexStart = Promise.resolve().then(async () => {
        try {
          codex.start(rpc)

          await adapter.initialize()

          if (!stopping) {
            codexRunning = true

            rpc.emit('online')
          }
        } catch (cause) {
          await codex.stopAndWait()

          const message = 'Codex 初始化失败，请检查 CLI 后重启代理'

          rpc.emit('offline', message)

          if (cliStartup) {
            codexStart = undefined
          }

          throw new Error(message, { cause })
        }
      })
    }

    return codexStart
  }

  const gateway = new ProviderGateway(
    port,
    token,
    localProvider,
    managed.upstreams,
    ensureManaged,
    (migration, deletion) => restart.restart(migration, deletion),
    new SpeechConfiguration(process.env, undefined, (values) => {
      for (const key of Object.keys(values)) {
        delete restartEnvironment[key]
      }
    }),
    undefined,
    api,
    relay,
    cliStartup && {
      settings: cliStartup,
      isDormant: (provider) =>
        provider === localProvider
          ? !codexStart
          : managed.services.get(provider)?.dormant === true,
      isRunning: (provider) =>
        provider === localProvider
          ? codexRunning
          : managed.services.get(provider)?.running === true,
      startLocal: startCodex,
      stop: async (provider) => {
        if (provider === localProvider) {
          await codexStart?.catch(() => {})

          await codex.stopAndWait()

          codexStart = undefined
        } else {
          await managed.services.get(provider)?.stopAndWait()
        }
      },
    },
  )

  const batteryMail =
    process.env.AGENT_MANAGED_CHILD === '1' ? undefined : new BatteryMail()
  const battery = new ComputerBattery((snapshot) => {
    gateway.updateDesktopPetBattery(snapshot)

    gateway.broadcast('device.battery.changed', snapshot)

    void batteryMail?.observe(snapshot).catch(() => {
      console.error('电脑电量提醒邮件发送失败，请检查 SMTP 配置或授权码')

      gateway.broadcast('notification.email', { status: 'failed' })
    })
  })
  const temperatureMail =
    process.env.AGENT_MANAGED_CHILD === '1' ? undefined : new TemperatureMail()
  const temperature = new ComputerTemperature(
    (snapshot) => {
      gateway.broadcast('device.temperature.changed', snapshot)

      void temperatureMail?.observe(snapshot).catch(() => {
        console.error('电脑高温提醒邮件发送失败，请检查现有 SMTP 配置或授权码')

        gateway.broadcast('notification.email', { status: 'failed' })
      })
    },
    undefined,
    thermalPolicy,
  )
  let runtime: AgentRuntime

  try {
    runtime = new AgentRuntime(
      adapter,
      rpc,
      registry,
      gateway,
      join(
        process.env.CODEX_HOME || join(homedir(), '.codex'),
        '.codex-global-state.json',
      ),
      undefined,
      undefined,
      battery,
      join(process.env.CODEX_HOME!, 'remote-prompt-queue.json'),
      temperature,
    )
  } catch (cause) {
    gateway.close()

    codex.stop()

    throw cause
  }

  const restart = new AgentRestart(async () => {
    await shutdown()

    process.exit(0)
  }, restartEnvironment)

  try {
    if (process.env.AGENT_MANAGED_CHILD !== '1') {
      gateway.enableWorkspace(
        registry,
        join(privateConfigDirectory(), 'workspace'),
        (message, client) => runtime.handle(message, client),
        (destination) =>
          openDesktopPetWorkbench(
            destination,
            { port, token },
            privateConfigDirectory(),
          ),
      )
    }

    // 先监听代理网关，让电脑状态服务在 Codex 初始化或退出后仍可用。
    rpc.emit('offline', deferCodex ? 'Codex 等待按需启动' : 'Codex 正在启动')

    gateway.listen((message, client) =>
      gateway.handle(message, client, (request, phone) =>
        runtime.handle(request, phone),
      ),
    )

    await gateway.ready()

    if (process.env.AGENT_MANAGED_CHILD !== '1') {
      scheduleSoulCleanup()

      setInterval(scheduleSoulCleanup, 60 * 60 * 1000).unref()

      stopStorageMaintenance = scheduleStorageMaintenance({
        onResult: (result) => {
          if (result.deleted.length) {
            console.log(
              `空间清理：已删除 ${result.deleted.length} 项，释放 ${Math.round(result.bytes / 1024 ** 2)} MB`,
            )
          }

          for (const error of result.errors) {
            console.warn('空间清理已跳过：' + error.message)
          }
        },
        onError: (error) => console.warn('空间清理失败：' + error.message),
      })
    }
  } catch (cause) {
    runtime.attachments.close()

    gateway.close()

    throw cause
  }

  if (process.env.AGENT_MANAGED_CHILD !== '1') {
    gateway.startDesktopPet()
  }

  battery.start(
    process.platform === 'win32' && process.env.AGENT_MANAGED_CHILD !== '1'
      ? join(privateConfigDirectory(), 'desktop-pet-power.changed')
      : undefined,
  )

  gateway.startResourceMonitor()

  const managedCodex =
    process.platform === 'linux' &&
    (codexProfile === 'codex2' || codexProfile === 'codex3')

  if (!managedCodex) {
    process.send?.({ type: 'cli.ready' })
  }

  if (process.send) {
    process.once('disconnect', () => {
      void shutdown()
    })
  }

  temperature.start()

  if (!['codex2', 'codex3'].includes(process.env.CODER_CODEX_PROFILE || '')) {
    void historySync.start()
  }

  try {
    relay?.start()
  } catch (cause) {
    console.error(
      '公网中转未启动：',
      cause instanceof Error ? cause.message : cause,
    )
  }

  console.log('PC Agent ready: ws://127.0.0.1:' + port)

  if (
    process.env.CODER_DOCKER !== '1' &&
    process.env.CODER_HIDE_AGENT_TOKEN !== '1'
  ) {
    console.log('手机连接口令: ' + token)
  }

  for (const entries of Object.values(networkInterfaces())) {
    for (const address of entries || []) {
      if (address.family === 'IPv4' && !address.internal) {
        console.log('局域网 WebSocket: ws://' + address.address + ':' + port)
      }
    }
  }

  /** 合并关闭请求，重启接替进程在清理完成后再接管数据。 */
  function shutdown() {
    shutdownPending ??= stopServices()

    return shutdownPending
  }

  /** 停止代理及持有数据目录的服务。 */
  async function stopServices() {
    stopping = true

    stopStorageMaintenance?.()

    for (const service of managed.services.values()) {
      service.stop()
    }

    battery.stop()

    temperature.stop()

    historySync.stop()

    runtime.attachments.close()

    relay?.stop()

    gateway.close()

    codex.stop()

    await new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, 8000)

      timeout.unref()

      void Promise.allSettled([
        closeSoulMemoryIndexes(),
        gateway.waitForAuxiliaryExit(),
        ...[...managed.services.values()].map((service) =>
          service.waitForExit(),
        ),
        new Promise<void>((done) => {
          const child = codex.process

          if (!child || child.exitCode !== null || child.signalCode !== null) {
            done()

            return
          }

          child.once('exit', () => done())
        }),
      ]).then(() => {
        clearTimeout(timeout)

        resolve()
      })
    })

    await activityLogs().flush()
  }

  process.once('SIGINT', shutdown)

  process.once('SIGTERM', shutdown)

  for (const service of managed.services.values()) {
    service.on('unavailable', (message) => console.error(message))
  }

  const available = cliStartup ? new Set(gateway.providers) : undefined

  if (available && !preload.some((provider) => available.has(provider))) {
    preload = [localProvider]
  }
  const preloadChildren = Promise.allSettled(
    [...managed.services.keys()]
      .filter(
        (provider) =>
          !available ||
          (available.has(provider) &&
            !isApiProvider(provider) &&
            preload.includes(provider)),
      )
      .map(async (provider) => {
        try {
          await ensureManaged(provider)
        } catch (cause) {
          console.error(cause instanceof Error ? cause.message : String(cause))
        }
      }),
  )

  if (!cliStartup) {
    await preloadChildren
  }

  if (!stopping && preload.includes(localProvider)) {
    try {
      await startCodex()
    } catch (cause) {
      console.error(cause instanceof Error ? cause.message : String(cause))
    }
  }

  if (!stopping && managedCodex) {
    process.send?.({ type: 'cli.ready' })
  }
}

bootstrap().catch((error) => {
  console.error('启动失败:', error.message)

  process.exitCode = 1
})
