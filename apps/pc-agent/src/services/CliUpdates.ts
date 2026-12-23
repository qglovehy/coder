import { execFile } from 'node:child_process'
import { promisify, parseEnv } from 'node:util'
import {
  existsSync,
  readFileSync,
  readdirSync,
  mkdirSync,
  writeFileSync,
  renameSync,
} from 'node:fs'
import { dirname, join, isAbsolute, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { CliUpdateStatus } from '@coder/protocol/cliUpdates'
import {
  apiCliTypes,
  isDownloadableCli,
  type DownloadableCliType,
} from '@coder/protocol/apiConnections'
import {
  privateConfigDirectory,
  projectRoot,
} from '../../../../config/local.mjs'
import { resolveCodexBinary } from '../config/codex'
import { deepcodeBinary, deepcodePackageEntry } from '../deepseek/config'
import { claudeBinary } from '../claude/config'
import { grokBinary } from '../grok/config'
import { geminiBinary } from '../gemini/config'
import { grokLatestVersion, installGrokBinary } from '../grok/install'

const execute = promisify(execFile)
const npmRegistry = 'https://registry.npmjs.org'
type Provider = CliUpdateStatus['provider']
const binaryKeys: Record<Provider, string> = {
  codex: 'CODEX_BIN',
  deepseek: 'DEEPCODE_BIN',
  grok: 'GROK_BIN',
  claude: 'CLAUDE_BIN',
  gemini: 'GEMINI_BIN',
}
const packages = {
  codex: '@openai/codex',
  deepseek: '@vegamo/deepcode-cli',
  grok: '',
  claude: '@anthropic-ai/claude-code',
  gemini: '@google/gemini-cli',
}

/** 只比较正式的数字版本，避免字符串排序把 1.10 判为小于 1.9。
 * @param latest 官方稳定版本。
 * @param current 已安装版本。
 */
export function newerCliVersion(latest: string, current: string) {
  const left = latest.split('.').map(Number)
  const right = current.split('.').map(Number)

  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) {
      return left[index] > right[index]
    }
  }

  return false
}

/** 维护可更新 CLI 的稳定版本，更新安装到独立目录，不中断正在运行的任务。 */
export class CliUpdates {
  private states: CliUpdateStatus[] = apiCliTypes.map((provider) => ({
    provider,
    installed: false,
    installable: false,
    current: '',
    latest: '',
    available: false,
    updating: false,
    restartRequired: false,
    error: '',
  }))
  private checking?: Promise<CliUpdateStatus[]>
  private checkingProviders = new Map<Provider, Promise<void>>()

  /** 可注入网络、进程及私有目录，测试无需下载或登录。
   * @param directory 本机私有配置根目录。
   * @param command 执行固定 CLI 与 npm 参数。
   * @param latest 读取固定包的官方稳定版本。
   * @param grokInstall 下载 Grok 官方原生程序，可替换为隔离测试边界。
   */
  constructor(
    private directory = privateConfigDirectory(),
    private command: (
      binary: string,
      args: string[],
    ) => Promise<string> = async (binary, args) =>
      (
        await execute(binary, args, {
          windowsHide: true,
          timeout: args.includes('--version') ? 10000 : 600000,
          maxBuffer: 1024 * 1024,
        })
      ).stdout,
    private latest: (provider: Provider) => Promise<string> = async (
      provider,
    ) => {
      if (provider === 'grok') {
        return grokLatestVersion()
      }

      const response = await fetch(
        npmRegistry + '/' + encodeURIComponent(packages[provider]) + '/latest',
        { signal: AbortSignal.timeout(8000) },
      )

      if (!response.ok) {
        throw new Error('无法读取官方版本，请稍后重试')
      }

      return ((await response.json()) as { version: string }).version
    },
    private grokInstall = installGrokBinary,
  ) {}

  /** 检查可选 CLI 的本机程序，目录查询不会联网。
   * @param provider 由用户手动下载的 CLI。
   * @param environment 目标代理实际使用的运行环境。
   */
  hasProgram(provider: DownloadableCliType, environment = process.env) {
    try {
      this.program(provider, environment)

      return true
    } catch {
      return false
    }
  }

  /** 返回可序列化快照，调用方不能修改内部更新状态。 */
  status() {
    return this.states.map((state) => ({ ...state }))
  }

  /** 按与本机配置一致的路径读取 CLI，不覆盖终端的其他设置。
   * @param provider 目标提供商。
   * @param environment 目标代理实际使用的运行环境。
   */
  private program(provider: Provider, environment = process.env) {
    const file = join(
      this.directory,
      provider === 'codex' ? 'agent.env' : 'agent.' + provider + '.env',
    )
    const configured = existsSync(file)
      ? parseEnv(readFileSync(file, 'utf8'))
      : {}
    const env: NodeJS.ProcessEnv = {
      ...environment,
      ...configured,
      CODER_CONFIG_DIR: this.directory,
    }

    if (provider === 'claude') {
      return claudeBinary({
        ...env,
        CLAUDE_BIN: environment.CLAUDE_BIN?.trim() || configured.CLAUDE_BIN,
      })
    }

    if (provider === 'grok') {
      if (environment.GROK_BIN?.trim()) {
        env.GROK_BIN = environment.GROK_BIN
      }

      return grokBinary(env)
    }

    if (provider === 'gemini') {
      return geminiBinary({
        ...env,
        GEMINI_BIN: environment.GEMINI_BIN?.trim() || configured.GEMINI_BIN,
      })
    }

    if (provider === 'deepseek' && environment.DEEPCODE_BIN?.trim()) {
      env.DEEPCODE_BIN = environment.DEEPCODE_BIN
    }

    if (provider === 'codex') {
      const path = resolveCodexBinary(env)

      return {
        binary: isAbsolute(path)
          ? path
          : path.includes('/')
            ? resolve(projectRoot, path)
            : path,
        binaryArgs: [] as string[],
      }
    }

    return deepcodeBinary(env)
  }

  /** 打开设置时并行检查版本；重复打开共享进行中的检查。
   * @param provider 可选的单个 CLI 标识；省略时检查全部。
   */
  check(provider?: unknown) {
    if (provider !== undefined) {
      if (!this.states.some((state) => state.provider === provider)) {
        throw new Error('不支持的 CLI')
      }

      return this.performCheck(provider as Provider)
    }

    this.checking ||= this.performCheck().finally(() => {
      this.checking = undefined
    })

    return this.checking
  }

  /** 读取实际版本并保留更新进行中的状态，不用请求失败伪装“已是最新”。
   * @param provider 可选的单个 CLI 标识。
   */
  private async performCheck(provider?: Provider) {
    await Promise.all(
      this.states
        .filter((state) => !provider || state.provider === provider)
        .map((state) => {
          let pending = this.checkingProviders.get(state.provider)

          if (!pending) {
            pending = this.checkProgram(state).finally(() => {
              this.checkingProviders.delete(state.provider)
            })

            this.checkingProviders.set(state.provider, pending)
          }

          return pending
        }),
    )

    return this.status()
  }

  /** 分别读取本机安装状态和官方版本。
   * @param state 待检查的工具状态。
   */
  private async checkProgram(state: CliUpdateStatus) {
    if (state.updating || state.restartRequired) {
      return
    }

    state.error = ''

    state.current = ''

    state.available = false

    state.installable = false

    try {
      let program

      try {
        program = this.program(state.provider)
      } catch {
        program = undefined
      }

      state.installed = Boolean(program)

      if (program) {
        const output = await this.command(program.binary, [
          ...program.binaryArgs,
          '--version',
        ]).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') {
            state.installed = false

            return ''
          }
          throw error
        })

        if (state.installed) {
          const current = new RegExp('\\b(\\d+\\.\\d+\\.\\d+)\\b').exec(
            output,
          )?.[1]

          if (!current) {
            throw new Error('无法读取已安装版本')
          }

          state.current = current
        }
      }

      const latest = await this.latest(state.provider)

      if (!new RegExp('^\\d+\\.\\d+\\.\\d+$').test(latest)) {
        throw new Error('官方版本信息无效')
      }

      state.latest = latest

      state.installable = !state.installed

      state.available =
        state.installed && newerCliVersion(latest, state.current)
    } catch (error) {
      state.error = error instanceof Error ? error.message : '检查版本失败'
    }
  }

  /** 后台安装指定稳定版本，网络任务不占用 WebSocket 请求超时。
   * @param provider 请求安装或更新的 CLI。
   * @param changed 已成功安装或更新时刷新客户端目录。
   */
  update(provider: unknown, changed?: () => void) {
    const state = this.states.find((item) => item.provider === provider)

    if (
      !state ||
      (!state.installed && !state.installable) ||
      (!state.available && !state.installable) ||
      state.updating ||
      state.restartRequired ||
      !new RegExp('^\\d+\\.\\d+\\.\\d+$').test(state.latest)
    ) {
      throw new Error('当前 CLI 无可执行的更新，请重新检查版本')
    }

    const key = binaryKeys[state.provider]

    if (state.provider !== 'codex' && process.env[key]?.trim()) {
      const file = join(this.directory, 'agent.' + state.provider + '.env')
      const configured = existsSync(file)
        ? parseEnv(readFileSync(file, 'utf8'))[key]
        : ''
      const normalize = (path: string) =>
        process.platform === 'win32'
          ? resolve(path).toLowerCase()
          : resolve(path)

      if (
        !configured ||
        normalize(configured) !== normalize(process.env[key]!)
      ) {
        throw new Error(
          key +
            ' 由启动环境单独指定，请移除该覆盖并重启代理后更新，避免重启仍使用旧程序',
        )
      }
    }

    state.updating = true

    state.error = ''

    state.progress = undefined

    void this.install(state)
      .then(() => {
        state.updating = false

        changed?.()
      })
      .catch((error) => {
        state.error =
          error instanceof Error ? error.message : '更新失败，请重试'
      })
      .finally(() => {
        state.updating = false
      })

    return this.status()
  }

  /** 安装并验证新程序，最后原子切换配置；失败保留原程序和账号。
   * @param state 当前提供商的更新状态。
   */
  private async install(state: CliUpdateStatus) {
    const wasInstalled = state.installed
    const nodeDirectory = dirname(process.execPath)
    const npm = [
      join(nodeDirectory, 'node_modules/npm/bin/npm-cli.js'),
      join(nodeDirectory, '../lib/node_modules/npm/bin/npm-cli.js'),
    ].find(existsSync)

    if (state.provider !== 'grok' && !npm) {
      throw new Error('缺少 npm，请使用包内 Node 启动代理后更新')
    }

    const prefix = join(
      this.directory,
      'tools/cli-versions',
      state.provider,
      state.latest + '-' + randomUUID(),
    )

    let binary = ''
    let packageName = packages[state.provider]

    if (state.provider === 'claude') {
      const { platform, arch } = process

      if (
        !['win32', 'darwin', 'linux'].includes(platform) ||
        !['x64', 'arm64'].includes(arch)
      ) {
        throw new Error('当前系统架构不支持下载 Claude CLI')
      }
      const report = process.report.getReport() as {
        header?: { glibcVersionRuntime?: string }
      }
      const variant =
        platform === 'linux' && !report.header?.glibcVersionRuntime
          ? '-musl'
          : ''

      packageName += '-' + platform + '-' + arch + variant
    }

    if (state.provider === 'grok') {
      binary = await this.grokInstall(prefix, state.latest, {
        progress: (percent) => {
          state.progress = percent
        },
      })
    } else if (npm) {
      await this.command(process.execPath, [
        npm,
        'install',
        '--prefix',
        prefix,
        '--registry=' + npmRegistry,
        '--' + packageName.split('/')[0] + ':registry=' + npmRegistry,
        '--include=optional',
        '--no-audit',
        '--no-fund',
        ...(state.provider === 'claude' ? ['--ignore-scripts'] : []),
        packageName + '@' + state.latest,
      ])
    }

    if (state.provider === 'codex') {
      binary = this.findNative(join(prefix, 'node_modules/@openai'))
    } else if (state.provider === 'deepseek') {
      binary = deepcodePackageEntry(
        join(prefix, 'node_modules/@vegamo/deepcode-cli'),
      )
    } else if (state.provider === 'claude') {
      binary = join(
        prefix,
        'node_modules',
        packageName,
        process.platform === 'win32' ? 'claude.exe' : 'claude',
      )
    } else if (state.provider !== 'grok') {
      const root = join(prefix, 'node_modules', packages[state.provider])
      const meta = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
      const entry =
        typeof meta.bin === 'string' ? meta.bin : meta.bin?.[state.provider]

      if (
        typeof entry !== 'string' ||
        isAbsolute(entry) ||
        (resolve(root, entry).startsWith(root + '/') === false &&
          resolve(root, entry).startsWith(root + '\\') === false)
      ) {
        throw new Error('CLI 程序入口无效，未切换配置')
      }

      binary = resolve(root, entry)
    }

    if (!binary || !existsSync(binary)) {
      throw new Error('未找到更新后的程序，未切换配置')
    }

    const isScript = new RegExp('\\.[cm]?js$').test(binary)
    const output = await this.command(isScript ? process.execPath : binary, [
      ...(isScript ? [binary] : []),
      '--version',
    ])

    if (
      new RegExp('\\b(\\d+\\.\\d+\\.\\d+)\\b').exec(output)?.[1] !==
      state.latest
    ) {
      throw new Error('新版本校验失败，未切换配置')
    }

    const file = join(
      this.directory,
      state.provider === 'codex'
        ? 'agent.env'
        : 'agent.' + state.provider + '.env',
    )
    const key = binaryKeys[state.provider]
    const original = existsSync(file) ? readFileSync(file, 'utf8') : ''
    const expression = new RegExp(
      '^[ \\t]*(?:export[ \\t]+)?' + key + '[ \\t]*=[^\\r\\n]*',
      'gm',
    )
    const line = key + '=' + JSON.stringify(binary.replaceAll('\\', '/'))
    const content = expression.test(original)
      ? original.replace(expression, () => line)
      : original + '\n' + line + '\n'
    const temporary = file + '.' + randomUUID() + '.next'

    mkdirSync(this.directory, { recursive: true })

    writeFileSync(temporary, content, { mode: 0o600, flag: 'wx' })

    renameSync(temporary, file)

    state.current = state.latest

    state.installed = true

    state.installable = false

    state.available = false

    state.progress = 100

    state.restartRequired = isDownloadableCli(state.provider)
      ? wasInstalled || Boolean(parseEnv(original)[key]?.trim())
      : true
  }

  /** 在新安装包中寻找原生 Codex，不跟随目录链接。
   * @param directory 新安装的官方包目录。
   * @param depth 有限遍历深度。
   */
  private findNative(directory: string, depth = 0): string {
    if (!existsSync(directory) || depth > 9) {
      return ''
    }

    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)

      if (
        entry.isFile() &&
        entry.name === (process.platform === 'win32' ? 'codex.exe' : 'codex')
      ) {
        return path
      }

      if (entry.isDirectory()) {
        const found = this.findNative(path, depth + 1)

        if (found) {
          return found
        }
      }
    }

    return ''
  }
}
