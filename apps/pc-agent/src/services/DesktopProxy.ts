import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { Agent, EnvHttpProxyAgent, fetch, setGlobalDispatcher } from 'undici'
import {
  privateConfigDirectory,
  projectRoot,
} from '../../../../config/local.mjs'
import {
  dockerProxyConfiguration,
  dockerProxyStatus,
  readDockerProxy,
  selectDockerProxy,
  writeDockerJson,
} from '../../../../scripts/docker-config.mjs'
import type { DockerProxyConfiguration } from '@coder/protocol/dockerProxy'

const execute = promisify(execFile)
const loopback = '127.0.0.1'

/** 分配两个不同的回环端口，避开已在运行的 Clash 或其他应用。 */
async function proxyPorts() {
  const listeners = [createServer(), createServer()]

  try {
    return await Promise.all(
      listeners.map(
        (listener) =>
          new Promise<number>((resolve, reject) => {
            listener.once('error', reject)

            listener.listen(0, loopback, () => {
              const address = listener.address()

              if (address && typeof address === 'object') {
                resolve(address.port)
              }
            })
          }),
      ),
    )
  } finally {
    await Promise.all(
      listeners.map((listener) => new Promise((done) => listener.close(done))),
    )
  }
}

/** 管理桌面安装包自带的代理，只为 CodeR 及其子进程配置网络。 */
export class DesktopProxy {
  private child?: ChildProcess
  private endpoint?: {
    hostname: string
    port: number
    headers: { Authorization: string }
  }
  private startupConfiguration?: string
  private runningFile?: string
  private busy = false

  /** 解析当前安装的内核与独立的私有配置目录。
   * @param binary 安装包中的 Mihomo 程序路径。
   * @param directory 获取桌面代理私有目录的方法。
   */
  constructor(
    private readonly binary = join(
      projectRoot,
      'runtime/mihomo',
      process.platform + '-' + process.arch,
      process.platform === 'win32' ? 'mihomo.exe' : 'mihomo',
    ),
    private readonly directory = () =>
      join(privateConfigDirectory(), 'desktop-proxy'),
  ) {}

  /** 仅声明当前安装中实际可用的桌面代理能力。 */
  get supported() {
    return (
      ['win32', 'darwin'].includes(process.platform) && existsSync(this.binary)
    )
  }

  /** 在启动 CLI 前读取已保存的设置并等待内核就绪。
   * @param environment 启动 CodeR 与其子进程时使用的环境变量。
   */
  async start(environment: NodeJS.ProcessEnv = process.env) {
    const directory = this.directory()
    const home = join(directory, 'clash')
    const file = join(home, 'config.json')

    this.startupConfiguration = existsSync(file)
      ? readFileSync(file, 'utf8')
      : undefined

    if (!readDockerProxy(directory).enabled) {
      return
    }

    const direct = new Agent()

    try {
      const [port, controlPort] = await proxyPorts()
      const secret = randomBytes(32).toString('hex')
      const endpoint = {
        hostname: loopback,
        port: controlPort,
        headers: { Authorization: 'Bearer ' + secret },
      }
      const runningFile = join(
        home,
        'running-' + randomBytes(8).toString('hex') + '.json',
      )

      this.runningFile = runningFile

      writeDockerJson(runningFile, {
        ...JSON.parse(this.startupConfiguration!),
        'mixed-port': port,
        'external-controller': loopback + ':' + controlPort,
        secret,
      })

      const child = spawn(this.binary, ['-d', home, '-f', runningFile], {
        stdio: 'ignore',
        windowsHide: true,
      })

      this.child = child

      child.once('error', () => {
        this.clearChild(child)
      })

      child.once('exit', () => {
        this.clearChild(child)
      })

      const deadline = Date.now() + 15000

      while (this.child === child && Date.now() < deadline) {
        try {
          const response = await fetch(
            'http://' + loopback + ':' + controlPort + '/configs',
            {
              headers: endpoint.headers,
              signal: AbortSignal.timeout(500),
              redirect: 'error',
              dispatcher: direct,
            },
          )
          const configuration = response.ok
            ? ((await response.json()) as { 'mixed-port'?: number })
            : undefined

          if (configuration?.['mixed-port'] === port) {
            this.endpoint = endpoint
            const proxy = 'http://' + loopback + ':' + port
            const noProxy = [
              'localhost',
              loopback,
              '::1',
              '[::1]',
              environment.no_proxy || environment.NO_PROXY,
            ]
              .filter(Boolean)
              .join(',')

            Object.assign(environment, {
              HTTP_PROXY: proxy,
              HTTPS_PROXY: proxy,
              ALL_PROXY: proxy,
              http_proxy: proxy,
              https_proxy: proxy,
              all_proxy: proxy,
              NO_PROXY: noProxy,
              no_proxy: noProxy,
              NODE_USE_ENV_PROXY: '1',
            })

            setGlobalDispatcher(
              new EnvHttpProxyAgent({
                httpProxy: proxy,
                httpsProxy: proxy,
                noProxy,
              }),
            )

            return
          }

          await response.body?.cancel().catch(() => {})
        } catch {
          // 进程启动期间控制端口可能尚未监听。
        }

        await delay(150)
      }

      throw new Error('代理内核未能启动')
    } catch (cause) {
      this.stop()

      throw cause
    } finally {
      await direct.destroy()
    }
  }

  /** 读取已保存的表单与正在运行的节点，区分待重启和启动失败。 */
  async status(): Promise<DockerProxyConfiguration> {
    const directory = this.directory()
    const file = join(directory, 'clash/config.json')
    const current = existsSync(file) ? readFileSync(file, 'utf8') : undefined
    const value = readDockerProxy(directory)

    if (current !== this.startupConfiguration) {
      return { ...value, restartRequired: true }
    }

    if (!value.enabled) {
      return value
    }

    if (this.endpoint) {
      try {
        return await dockerProxyStatus(directory, this.endpoint)
      } catch {
        // 配置仍可编辑，以便在内核异常时恢复。
      }
    }

    return { ...value, runtimeError: '代理内核不可用，请检查配置后重启 CodeR' }
  }

  /** 先校验候选配置，再保存供下一次启动使用。
   * @param input 认证后的代理配置请求。
   */
  async configure(input: unknown) {
    if (this.busy) {
      throw new Error('代理配置正在处理，请稍后重试')
    }

    this.busy = true

    try {
      const home = join(this.directory(), 'clash')
      const file = join(home, 'config.json')
      const previous = existsSync(file)
        ? JSON.parse(readFileSync(file, 'utf8'))
        : {}
      const value = dockerProxyConfiguration(input, previous)
      const subscription = (input as { subscription?: unknown }).subscription

      if (
        typeof subscription === 'string' &&
        subscription.trim() &&
        !value['proxy-providers'] &&
        !value['x-coder-upload-name']
      ) {
        value['x-coder-subscription'] = subscription.trim()
      }

      if (JSON.stringify(previous) === JSON.stringify(value)) {
        return await this.status()
      }

      mkdirSync(home, { recursive: true, mode: 0o700 })
      const candidate = mkdtempSync(join(home, 'validate-'))

      try {
        const configuration = join(candidate, 'config.json')

        writeDockerJson(configuration, value)

        await execute(
          this.binary,
          ['-t', '-d', candidate, '-f', configuration],
          {
            timeout: 30000,
            windowsHide: true,
          },
        )
      } catch {
        throw new Error('代理配置校验失败，请检查订阅地址或 Clash 文件')
      } finally {
        rmSync(candidate, { recursive: true, force: true })
      }

      writeDockerJson(file, value)

      return await this.status()
    } finally {
      this.busy = false
    }
  }

  /** 切换已经运行的节点，不需要重启 CLI。
   * @param input 认证后的节点选择请求。
   */
  async select(input: { name?: unknown } | null) {
    if (this.busy) {
      throw new Error('代理配置正在处理，请稍后重试')
    }

    this.busy = true

    try {
      if (!this.endpoint || (await this.status()).restartRequired) {
        throw new Error('请在代理配置生效后再选择节点')
      }

      await selectDockerProxy(this.directory(), this.endpoint, input?.name)

      return await this.status()
    } finally {
      this.busy = false
    }
  }

  /** 清理已退出的内核状态和带控制密钥的临时配置。
   * @param child 退出的内核进程。
   */
  private clearChild(child: ChildProcess) {
    if (this.child !== child) {
      return
    }

    this.child = undefined

    this.endpoint = undefined

    if (this.runningFile) {
      rmSync(this.runningFile, { force: true })

      this.runningFile = undefined
    }
  }

  /** 在 CodeR 停止时关闭其代理内核。 */
  stop() {
    const child = this.child

    if (child) {
      child.kill()

      this.clearChild(child)
    }
  }
}

export const desktopProxy = new DesktopProxy()

/** 通知界面当前设备提供哪种代理配置。 */
export function proxyConfigurationMode() {
  if (process.env.CODER_DOCKER === '1') {
    return 'docker'
  }

  if (desktopProxy.supported) {
    return 'desktop'
  }
}
