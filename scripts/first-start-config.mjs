import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify, parseEnv } from 'node:util'
import {
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
  statSync,
} from 'node:fs'
import { dirname, isAbsolute, join, resolve, delimiter } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readWebPort } from './web-port.mjs'
import { linuxNpmPath } from './platform-runtime.mjs'
import {
  bundledDependencyArchive,
  unpackBundledDependencies,
} from './mac-offline-dependencies.mjs'
import {
  initializeAgentEnvironment,
  loadLocalAgentEnvironment,
  privateConfigDirectory,
  privateConfigFile,
  realLocation,
  projectRoot,
} from '../config/local.mjs'

/** 优先校验包内 Codex CLI，只有无内置程序的安装方式才查询官方稳定版。
 * @param options 安装目录、运行环境及可替换的命令执行边界。
 */
export async function prepareCodexCli(options = {}) {
  const workspace = options.workspace || projectRoot
  const directory = options.directory || privateConfigDirectory()
  const environment = options.environment || process.env
  const runtime = options.nodePath || process.execPath
  const execute = options.execute || promisify(execFile)
  const configuration = join(directory, 'agent.env')
  const codexManifest = join(workspace, 'runtime/codex.json')
  const windowsBootstrap = join(workspace, 'runtime/windows-bootstrap.json')

  if (existsSync(codexManifest)) {
    const manifest = JSON.parse(readFileSync(codexManifest, 'utf8'))
    const entry = manifest.binaries?.[process.platform + '-' + process.arch]
    const binary = entry && resolve(workspace, entry)

    if (
      !binary ||
      !binary.startsWith(
        resolve(workspace) + (process.platform === 'win32' ? '\\' : '/'),
      ) ||
      !existsSync(binary)
    ) {
      throw new Error('包内 Codex CLI 不完整')
    }
    const result = await execute(binary, ['--version'], {
      cwd: workspace,
      env: environment,
      windowsHide: true,
      timeout: 30000,
    })

    if (result.stdout.trim() !== 'codex-cli ' + manifest.version) {
      throw new Error('包内 Codex CLI 版本校验失败')
    }

    saveProgramPath(configuration, 'CODEX_BIN', binary)

    return { version: manifest.version, binary }
  }
  const bundled = findProgram(
    join(workspace, 'runtime/windows-clis/node_modules/@openai'),
    process.platform === 'win32' ? 'codex.exe' : 'codex',
  )

  if (
    options.bundledOnly ||
    (process.platform === 'win32' && existsSync(windowsBootstrap))
  ) {
    const manifest = JSON.parse(readFileSync(windowsBootstrap, 'utf8'))
    const version = manifest.codexVersion

    if (
      !bundled ||
      typeof version !== 'string' ||
      !new RegExp('^\\d+\\.\\d+\\.\\d+$').test(version)
    ) {
      throw new Error('安装包内 Codex CLI 不完整，请重新下载安装包')
    }
    const result = await execute(bundled, ['--version'], {
      cwd: workspace,
      env: environment,
      windowsHide: true,
      timeout: 30000,
    })

    if (result.stdout.trim() !== 'codex-cli ' + version) {
      throw new Error('包内 Codex CLI 运行版本校验失败，未切换原有配置')
    }

    saveProgramPath(configuration, 'CODEX_BIN', bundled)

    return { version, binary: bundled }
  }

  const npm =
    options.npmPath ||
    (process.platform === 'linux'
      ? linuxNpmPath(runtime, environment)
      : join(dirname(runtime), 'node_modules/npm/bin/npm-cli.js'))
  const settings = {
    cwd: workspace,
    env: environment,
    windowsHide: true,
    timeout: 180000,
    maxBuffer: 8 * 1024 * 1024,
  }
  const registry = 'https://registry.npmjs.org'
  let latest

  try {
    const result = await execute(
      runtime,
      [
        npm,
        'view',
        '@openai/codex@latest',
        'version',
        '--json',
        '--prefer-online',
        '--registry=' + registry,
        '--@openai:registry=' + registry,
        '--fetch-retries=2',
        '--fetch-timeout=60000',
      ],
      settings,
    )

    latest = JSON.parse(result.stdout)

    if (
      typeof latest !== 'string' ||
      !new RegExp('^\\d+\\.\\d+\\.\\d+$').test(latest)
    ) {
      throw new Error('版本格式无效')
    }
  } catch (cause) {
    throw new Error('无法确认 Codex CLI 最新稳定版，请检查网络后重试', {
      cause,
    })
  }

  const candidates = []

  try {
    const resolveBinary =
      options.resolveBinary ||
      (await import('../apps/pc-agent/src/config/codex.ts')).resolveCodexBinary

    candidates.push(resolveBinary(environment))
  } catch {
    // 尚未安装 Codex 时继续检查包内程序或安装官方版本。
  }

  candidates.push(bundled)

  for (const binary of new Set(candidates.filter(Boolean))) {
    try {
      const result = await execute(binary, ['--version'], settings)

      if (result.stdout.trim() !== 'codex-cli ' + latest) {
        continue
      }
    } catch {
      // 不可运行的旧程序不能作为安装成功依据。
      continue
    }

    saveProgramPath(configuration, 'CODEX_BIN', binary)

    return { version: latest, binary }
  }

  const prefix = join(
    directory,
    'tools/cli-versions/codex',
    latest + '-' + randomUUID(),
  )

  await execute(
    runtime,
    [
      npm,
      'install',
      '--prefix',
      prefix,
      '--include=optional',
      '--no-audit',
      '--no-fund',
      '--registry=' + registry,
      '--@openai:registry=' + registry,
      '@openai/codex@' + latest,
    ],
    { ...settings, timeout: 10 * 60 * 1000 },
  )
  const binary = findProgram(
    join(prefix, 'node_modules/@openai'),
    process.platform === 'win32' ? 'codex.exe' : 'codex',
  )

  if (!binary) {
    throw new Error('未找到最新 Codex CLI 程序，未切换原有配置')
  }
  const result = await execute(binary, ['--version'], settings)

  if (result.stdout.trim() !== 'codex-cli ' + latest) {
    throw new Error('最新 Codex CLI 运行版本校验失败，未切换原有配置')
  }

  saveProgramPath(configuration, 'CODEX_BIN', binary)

  return { version: latest, binary }
}

/** 串行执行版本检查，发现原生库、权限或安装残缺时终止安装。
 * @param programs 所选 CLI 的实际运行入口。
 * @param environment 本次安装的私有环境。
 * @param execute 测试可替换的进程执行边界。
 */
export async function verifyCliPrograms(
  programs,
  environment,
  execute = promisify(execFile),
) {
  const versions = {}

  for (const [provider, program] of Object.entries(programs)) {
    try {
      const result = await execute(
        program.binary,
        [...program.binaryArgs, '--version'],
        {
          env: environment,
          timeout: 30000,
          maxBuffer: 256 * 1024,
          windowsHide: true,
        },
      )
      const version = result.stdout.trim()

      if (!version) {
        throw new Error('版本检查没有返回结果')
      }

      versions[provider] = version.split('\n')[0].slice(0, 160)
    } catch (cause) {
      throw new Error(
        provider +
          ' CLI 无法运行，请检查安装权限、系统原生依赖及安装日志后重试',
        { cause },
      )
    }
  }

  return { versions }
}

/** 认证并检查已运行代理的配置归属，同机解压副本可以复用同一套服务。
 * @param configuration 本机端口、连接口令及私有配置目录。
 */
export async function probeRunningAgent(configuration) {
  const { port, token, directory, timeout = 5000 } = configuration
  const { WebSocket } = await import('ws')

  return new Promise((resolveProbe, rejectProbe) => {
    const socket = new WebSocket('ws://127.0.0.1:' + port, {
      handshakeTimeout: timeout,
    })
    const prefix = randomUUID()
    let action = 'device.auth'
    let settled = false
    const timer = setTimeout(
      () => finish(new Error('已有端口未响应 CodeR 检查，请检查运行中的服务')),
      timeout,
    )

    /** 结束检查并清理连接；不会停止或切换现有代理。
     * @param error 验证失败原因，空值代表验证完成。
     * @param running 是否存在可以复用的本机代理。
     */
    function finish(error, running = false) {
      if (settled) {
        return
      }

      settled = true

      clearTimeout(timer)

      socket.terminate()

      if (error) {
        rejectProbe(error)
      } else {
        resolveProbe({ running })
      }
    }

    /** 发送固定的认证或配置检查请求，不执行任何写入动作。 */
    function request() {
      socket.send(
        JSON.stringify({
          version: 1,
          type: 'request',
          requestId: prefix + action,
          action,
          payload: action === 'device.auth' ? { token } : {},
        }),
      )
    }

    socket.on('open', request)

    socket.on('error', (error) =>
      finish(
        error.code === 'ECONNREFUSED'
          ? null
          : new Error('无法验证已有电脑服务，请检查端口 ' + port),
      ),
    )

    socket.on('close', () =>
      finish(new Error('已有电脑服务在验证完成前断开连接')),
    )

    socket.on('message', (raw) => {
      try {
        const message = JSON.parse(raw.toString())

        if (
          message.type !== 'response' ||
          message.requestId !== prefix + action
        ) {
          return
        }

        if (message.error) {
          throw new Error(
            '端口已占用，但现有服务的口令或配置不匹配，请先检查该服务',
          )
        }

        if (action === 'device.auth') {
          action = 'settings.status'

          request()

          return
        }

        const actual = message.payload?.configurationDirectory

        if (
          typeof actual !== 'string' ||
          !isAbsolute(actual) ||
          realLocation(actual) !== realLocation(directory)
        ) {
          throw new Error(
            '端口已被另一套配置的代理占用，请为独立实例配置不同端口',
          )
        }

        finish(null, true)
      } catch (error) {
        finish(error)
      }
    })
  })
}

/** 原子更新单个安装路径，不改动用户的其他配置。
 * @param file 私有环境文件。
 * @param key 固定的 CLI 配置键。
 * @param value 安装完成并校验过的程序路径。
 */
export function saveProgramPath(file, key, value) {
  if (
    !['CODEX_BIN', 'DEEPCODE_BIN', 'GROK_BIN'].includes(key) ||
    !isAbsolute(value) ||
    !existsSync(value)
  ) {
    throw new Error('CLI 安装路径无效，未修改配置')
  }

  const original = readFileSync(file, 'utf8')
  const line = key + '=' + JSON.stringify(value.replaceAll('\\', '/'))
  const expression = new RegExp(
    '^[ \\t]*(?:export[ \\t]+)?' + key + '[ \\t]*=[^\\r\\n]*',
    'gm',
  )
  const content = expression.test(original)
    ? original.replace(expression, () => line)
    : original + (original.endsWith('\n') ? '' : '\n') + line + '\n'
  const temporary = file + '.' + randomUUID() + '.next'

  writeFileSync(temporary, content, {
    encoding: 'utf8',
    mode: 0o600,
    flag: 'wx',
  })

  renameSync(temporary, file)
}

/** 在安装包内寻找指定原生程序，不跟随目录链接。
 * @param directory 可信包目录。
 * @param filename 固定的程序文件名。
 * @param depth 有限目录深度。
 */
export function findProgram(directory, filename, depth = 0) {
  if (!existsSync(directory) || depth > 9) {
    return ''
  }

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)

    if (entry.isFile() && entry.name === filename) {
      return path
    }

    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      const found = findProgram(path, filename, depth + 1)

      if (found) {
        return found
      }
    }
  }

  return ''
}

/** 检查 CLI 的绝对路径或 PATH 命令，避免把 Mac 上已有的 Codex 误判成未安装。
 * @param program CLI 解析器返回的程序路径或命令名。
 * @param environment 当前安装环境。
 */
export function programAvailable(program, environment = process.env) {
  const candidates = isAbsolute(program)
    ? [program]
    : (environment.PATH || '')
        .split(delimiter)
        .filter(isAbsolute)
        .map((directory) => join(directory, program))

  return candidates.some((file) => existsSync(file) && statSync(file).isFile())
}

/** 生成供本机工作台使用的连接地址。
 * @param configuration 本机代理端口与已保存的连接口令。
 * @param webPort 已就绪的网页服务端口。
 */
export function workspaceConnection(configuration, webPort) {
  const port = Number(configuration.AGENT_PORT || 8787)
  const token = configuration.AGENT_TOKEN || ''

  if (!Number.isInteger(port) || port < 1 || port > 65535 || !token) {
    throw new Error(
      '本机连接配置无效，请在 agent.env 中设置有效端口和连接口令',
    )
  }

  return {
    port,
    token,
    url:
      'http://127.0.0.1:' +
      webPort +
      '/#/pages/workspace/index?localSetup=' +
      encodeURIComponent(JSON.stringify({ port, token })),
  }
}

/** 初始化或检查安装状态，不安装依赖，也不自动登录任何账号。
 * @param action 安装器的固定操作。
 */
async function main(action) {
  if (action === 'restore-bundled-dependencies') {
    const archive = bundledDependencyArchive(projectRoot)

    if (!archive) {
      return false
    }

    await unpackBundledDependencies(projectRoot, archive)

    return true
  }

  initializeAgentEnvironment()

  if (action === 'initialize') {
    const saved = parseEnv(readFileSync(privateConfigFile('agent.env'), 'utf8'))

    return {
      directory: privateConfigDirectory(),
      environment: Object.fromEntries(
        ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'NODE_USE_ENV_PROXY'].map(
          (key) => [key, process.env[key] || saved[key] || ''],
        ),
      ),
    }
  }

  loadLocalAgentEnvironment()

  if (action === 'prepare-codex' || action === 'prepare-bundled-codex') {
    return prepareCodexCli({ bundledOnly: action === 'prepare-bundled-codex' })
  }

  if (action === 'configure-installation') {
    const file = privateConfigFile('installation.json')
    const temporary = file + '.' + randomUUID() + '.next'

    writeFileSync(
      temporary,
      JSON.stringify({
        deepseek: process.argv[3] !== '0',
      }) + '\n',
      { mode: 0o600, flag: 'wx' },
    )

    renameSync(temporary, file)

    return { configured: true }
  }

  if (action === 'connection') {
    return workspaceConnection(process.env, readWebPort())
  }

  if (action === 'running-agent') {
    return probeRunningAgent({
      port: Number(process.env.AGENT_PORT || 8787),
      token: process.env.AGENT_TOKEN || '',
      directory: privateConfigDirectory(),
    })
  }

  const { resolveCodexBinary } =
    await import('../apps/pc-agent/src/config/codex.ts')
  const { deepcodeBinary, deepcodePackageEntry } =
    await import('../apps/pc-agent/src/deepseek/config.ts')
  const directory = privateConfigDirectory()

  if (action === 'verify-clis') {
    const resolvers = {
      codex: () => ({ binary: resolveCodexBinary(), binaryArgs: [] }),
      deepseek: () => deepcodeBinary(process.env),
    }
    const programs = {}

    for (const provider of process.argv.slice(3)) {
      if (!Object.hasOwn(resolvers, provider)) {
        throw new Error('未知 CLI 校验参数')
      }

      if (provider !== 'codex') {
        loadLocalAgentEnvironment(
          new URL(
            '../apps/pc-agent/.env.' + provider + '.local',
            import.meta.url,
          ),
        )
      }

      programs[provider] = resolvers[provider]()
    }

    return verifyCliPrograms(programs, process.env)
  }

  if (action === 'inspect') {
    let codex = false

    try {
      codex = programAvailable(resolveCodexBinary())
    } catch {
      // 缺少 CLI 是首次安装的正常状态，安装器据此补齐。
    }

    let deepseek = false

    try {
      loadLocalAgentEnvironment(
        new URL('../apps/pc-agent/.env.deepseek.local', import.meta.url),
      )

      deepcodeBinary(process.env)

      deepseek = true
    } catch {
      /* Optional CLI not installed yet. */
    }

    return {
      codex,
      deepseek,
    }
  }

  const bundled = action.startsWith('configure-bundled-')
  const installation = bundled
    ? join(projectRoot, 'runtime/windows-clis/node_modules')
    : join(directory, 'tools/clis/node_modules')

  if (action === 'configure-codex' || action === 'configure-bundled-codex') {
    const binary = findProgram(
      join(installation, '@openai'),
      process.platform === 'win32' ? 'codex.exe' : 'codex',
    )

    saveProgramPath(privateConfigFile('agent.env'), 'CODEX_BIN', binary)
  } else if (
    action === 'configure-deepseek' ||
    action === 'configure-bundled-deepseek'
  ) {
    const binary = deepcodePackageEntry(
      join(installation, '@vegamo/deepcode-cli'),
    )

    saveProgramPath(
      privateConfigFile('agent.deepseek.env'),
      'DEEPCODE_BIN',
      binary,
    )
  } else {
    throw new Error('未知首次启动操作')
  }

  return { configured: true }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  console.log(JSON.stringify(await main(process.argv[2])))
}
