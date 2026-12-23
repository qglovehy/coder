import {
  existsSync,
  lstatSync,
  readlinkSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  realpathSync,
} from 'node:fs'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { parseEnv } from 'node:util'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  resolve,
  relative,
  sep,
} from 'node:path'
import { fileURLToPath } from 'node:url'

export const projectRoot = fileURLToPath(new URL('../', import.meta.url))
export const privateConfigMigrationMarker = '.coder-migration-origin.json'

/** 解析包含未创建后代目录的真实路径，避免目录链接绕过项目外边界。
 * @param path 待检查的绝对路径。
 */
export function realLocation(path) {
  if (existsSync(path)) {
    return realpathSync(path)
  }

  const parent = dirname(path)

  if (parent === path) {
    throw new Error('配置所在磁盘不存在')
  }

  return join(realLocation(parent), basename(path))
}

/** 获取私有配置的固定入口，供启动项和迁移设置使用。
 * @param environment 启动进程的环境变量。
 */
export function privateConfigAnchor(environment = process.env) {
  const directory = environment.CODER_CONFIG_DIR || join(homedir(), '.coder')

  if (!isAbsolute(directory)) {
    throw new Error('CODER_CONFIG_DIR 必须是绝对路径')
  }

  return resolve(directory)
}

/** 在配置目录外保存迁移指向，删除旧资料后仍可找到新目录。
 * @param anchor 固定的配置入口。
 */
export function privateConfigLocationFile(anchor) {
  return anchor + '.location.json'
}

/** 读取迁移指向并检查文件格式，旧版目录联接没有此设置。
 * @param anchor 固定的配置入口。
 */
export function privateConfigLocation(anchor) {
  const file = privateConfigLocationFile(anchor)
  const info = lstatSync(file, { throwIfNoEntry: false })

  if (!info) {
    return undefined
  }

  if (info.isFile()) {
    const { id, target, previous } = JSON.parse(readFileSync(file, 'utf8'))

    if (
      typeof id === 'string' &&
      new RegExp('^[a-f0-9-]{36}$', 'i').test(id) &&
      typeof target === 'string' &&
      isAbsolute(target) &&
      basename(target).toLowerCase() === '.coder' &&
      Array.isArray(previous) &&
      previous.every((path) => typeof path === 'string' && isAbsolute(path))
    ) {
      return { id, target, previous }
    }
  }

  throw new Error('CodeR 数据目录指向无效')
}

/** 获取当前用户实际使用的私有配置目录。
 * @param environment 启动进程的环境变量。
 */
export function privateConfigDirectory(environment = process.env) {
  const anchor = privateConfigAnchor(environment)
  const pointer = privateConfigLocation(anchor)
  const target = pointer?.target ?? anchor

  if (
    (pointer ||
      lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) &&
    !existsSync(target)
  ) {
    throw new Error(
      'CodeR 数据盘未连接或盘符已改变，请接回原磁盘并恢复原盘符后重试',
    )
  }

  const location = relative(realpathSync(projectRoot), realLocation(target))

  if (
    !location ||
    (!isAbsolute(location) &&
      location !== '..' &&
      !location.startsWith('..' + sep))
  ) {
    throw new Error('私有配置目录必须位于项目之外，不能存放在源码中')
  }

  if (pointer) {
    const info = lstatSync(target)
    const marker = join(target, privateConfigMigrationMarker)
    const origin = lstatSync(marker, { throwIfNoEntry: false })?.isFile()
      ? JSON.parse(readFileSync(marker, 'utf8'))
      : null

    if (
      !info.isDirectory() ||
      relative(realpathSync(target), target) ||
      typeof origin?.source !== 'string' ||
      relative(origin.source, anchor) ||
      origin.target !== target ||
      origin.id !== pointer.id
    ) {
      throw new Error('CodeR 无法验证已迁移的数据目录')
    }
  }

  return target
}

/** 更新指向以往数据目录内的绝对路径，保留外部配置路径。
 * @param path 配置文件或启动项保存的路径。
 * @param environment 启动进程的环境变量。
 */
export function followPrivateConfigPath(path, environment = process.env) {
  if (!path || !isAbsolute(path)) {
    return path
  }

  const anchor = privateConfigAnchor(environment)
  const pointer = privateConfigLocation(anchor)

  for (const previous of pointer ? [anchor, ...pointer.previous] : []) {
    const part = relative(previous, path)

    if (part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part)) {
      return join(privateConfigDirectory(environment), part)
    }
  }

  return path
}

/** 返回实际数据盘路径，供磁盘管理和迁移界面使用。
 * @param directory 统一配置入口返回的路径，可通过已迁移的目录联接访问。
 */
export function privateConfigStoragePath(directory = privateConfigDirectory()) {
  return realLocation(directory)
}

/** 检测配置目录或迁移盘缺失，启动帮助页可在代理尚未运行时读取。
 * @param environment 启动进程的环境变量。
 */
export function privateConfigAvailability(environment = process.env) {
  const path = privateConfigAnchor(environment)
  const pointer = privateConfigLocation(path)

  if (pointer) {
    return existsSync(pointer.target)
      ? { status: 'available' }
      : { status: 'offline', path, target: pointer.target }
  }

  if (existsSync(path)) {
    return { status: 'available' }
  }

  const link = lstatSync(path, { throwIfNoEntry: false })

  return link?.isSymbolicLink()
    ? {
        status: 'offline',
        path,
        target: resolve(dirname(path), readlinkSync(path)),
      }
    : { status: 'missing', path }
}

/** 生成私有配置文件路径，不允许文件名跳出配置目录。
 * @param name 配置目录内的相对文件名。
 */
export function privateConfigFile(name) {
  if (basename(name) !== name || name === '.' || name === '..') {
    throw new Error('私有配置文件名无效')
  }

  return join(privateConfigDirectory(), name)
}

/** 为尚未迁移的配置保留兼容读取，私有目录内的同名配置优先。
 * @param name 私有配置的文件名。
 * @param legacy 原项目内的兼容文件路径。
 */
export function localConfigFile(name, legacy) {
  const target = privateConfigFile(name)

  return existsSync(target) ? target : legacy
}

/** 找到代理环境文件；显式指定的测试或部署文件保持原样。
 * @param path 环境文件的绝对路径或文件 URL，省略时读取主代理配置。
 */
export function agentEnvironmentFile(
  path = join(projectRoot, 'apps/pc-agent/.env'),
) {
  const source = path instanceof URL ? fileURLToPath(path) : resolve(path)
  const profiles = {
    '.env': 'agent.env',
    '.env.deepseek.local': 'agent.deepseek.env',
    '.env.claude.local': 'agent.claude.env',
    '.env.grok.local': 'agent.grok.env',
    '.env.gemini.local': 'agent.gemini.env',
  }
  const name = basename(source)
  const expected = join(projectRoot, 'apps/pc-agent', name)
  const same =
    process.platform === 'win32'
      ? source.toLowerCase() === expected.toLowerCase()
      : source === expected

  return same && Object.hasOwn(profiles, name)
    ? localConfigFile(profiles[name], source)
    : source
}

/** 首次启动生成当前用户独有的固定连接口令，已有配置或旧配置不覆盖。 */
export function initializeAgentEnvironment() {
  const current = agentEnvironmentFile()
  const target = privateConfigFile('agent.env')

  if (existsSync(current) && current !== target) {
    return current
  }

  /** 以独占方式补全模板，并发启动时保留另一进程已创建的文件。
   * @param file 配置文件绝对路径。
   * @param content UTF-8 文本或配置模板字节。
   */
  function createIfMissing(file, content) {
    try {
      writeFileSync(file, content, {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
      })
    } catch (cause) {
      if (cause.code !== 'EEXIST') {
        throw cause
      }
    }
  }

  mkdirSync(dirname(target), { recursive: true, mode: 0o700 })

  try {
    const template = readFileSync(
      join(projectRoot, 'apps/pc-agent/.env.example'),
      'utf8',
    )

    writeFileSync(
      target,
      template.replace(
        new RegExp('^AGENT_TOKEN=.*$', 'm'),
        'AGENT_TOKEN=' + randomBytes(24).toString('hex'),
      ),
      { encoding: 'utf8', mode: 0o600, flag: 'wx' },
    )
  } catch (cause) {
    if (cause.code !== 'EEXIST') {
      throw cause
    }
  }

  for (const [name, source] of [
    ['agent.deepseek.env', 'apps/pc-agent/.env.deepseek.example'],
    ['agent.claude.env', 'apps/pc-agent/.env.claude.example'],
    ['agent.grok.env', 'apps/pc-agent/.env.grok.example'],
    ['relay.env', 'apps/relay-server/.env.example'],
    ['pack.android.local.json', 'apps/mobile/pack.android.example.json'],
  ]) {
    const file = privateConfigFile(name)

    createIfMissing(file, readFileSync(join(projectRoot, source)))
  }

  for (const [name, content] of [
    ['projects.json', '[]\n'],
    [
      'remote.json',
      JSON.stringify(
        { relayEnabled: false, relayUrl: '', deviceId: 'my-pc' },
        null,
        2,
      ) + '\n',
    ],
    [
      'README.md',
      '# CodeR 本机私有配置\n\nagent.env：手机连接口令、中转密钥、语音、SMTP、设备选项。\nagent.deepseek.env / agent.grok.env / agent.claude.env：各 CLI 专用选项。\nremote.json：中转地址和电脑标识；新安装默认关闭。\nprojects.json / projects.local.json：本机项目及排序。\npack.android.local.json：Android 打包参数。\nrelay.env：独立中转服务器的配置。\ncli/：各 CLI 的独立账号与会话；agent/：代理运行数据；logs/：日志。\n\n修改后重启 PC Agent。不要把此目录发给其他人。\n同机移动项目保留此目录即可；换电脑需检查本机路径并重新登录。\n项目交付请使用 Pack-CodeR-Release 入口。不要直接压缩开发目录。\n',
    ],
  ]) {
    const file = privateConfigFile(name)

    createIfMissing(file, content)
  }

  return target
}

/** 读取私有环境配置；Codex 使用已保存的安装路径，其他终端环境变量优先。
 * @param path 可选的环境文件路径，省略时初始化并读取主代理配置。
 */
export function loadLocalAgentEnvironment(path) {
  const file =
    path === undefined
      ? initializeAgentEnvironment()
      : agentEnvironmentFile(path)

  if (existsSync(file)) {
    const configured = parseEnv(readFileSync(file, 'utf8'))

    process.loadEnvFile(file)

    if (Object.hasOwn(configured, 'CODEX_BIN')) {
      process.env.CODEX_BIN = configured.CODEX_BIN
    }
  }

  for (const key of ['CODEX_BIN', 'DEEPCODE_BIN', 'GROK_BIN']) {
    const value = process.env[key]

    if (value && !isAbsolute(value) && new RegExp('[\\\\/]').test(value)) {
      process.env[key] = resolve(projectRoot, value)
    }
  }

  for (const key of [
    'CODEX_BIN',
    'CODER_CODEX_HOME',
    'CODER_CODEX2_HOME',
    'CODER_CODEX3_HOME',
    'DEEPCODE_BIN',
    'DEEPCODE_AGENT_HOME',
    'DEEPCODE_AGENT_CLI_HOME',
    'GROK_BIN',
    'GROK_AGENT_HOME',
    'GROK_AGENT_CLI_HOME',
    'CLAUDE_BIN',
    'CLAUDE_AGENT_HOME',
    'CLAUDE_AGENT_CONFIG_DIR',
    'GEMINI_BIN',
    'GEMINI_AGENT_HOME',
    'GEMINI_AGENT_CLI_HOME',
  ]) {
    if (process.env[key]) {
      process.env[key] = followPrivateConfigPath(process.env[key])
    }
  }
}

/** 获取本机初始项目列表；新安装使用不带个人路径的仓库默认值。 */
export function agentProjectsFile() {
  return localConfigFile(
    'projects.json',
    join(projectRoot, 'apps/pc-agent/config/projects.json'),
  )
}

/** 获取本机中转地址配置；新安装默认关闭公网中转。 */
export function agentRemoteFile() {
  return localConfigFile('remote.json', join(projectRoot, 'config/remote.json'))
}

/** 读取旧项目列表状态兼容路径，新安装及迁移后写入用户目录。 */
export function agentLocalProjectsFile() {
  if (
    new RegExp('^api-[a-f0-9]{32}$').test(
      process.env.CODER_API_CONNECTION_ID || '',
    )
  ) {
    const target = join(
      privateConfigDirectory(),
      'agent',
      process.env.CODER_API_CONNECTION_ID,
      'projects.json',
    )

    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })

    return target
  }
  const target = privateConfigFile('projects.local.json')
  const legacy = join(projectRoot, 'apps/pc-agent/config/projects.local.json')

  if (!existsSync(target) && existsSync(legacy)) {
    return legacy
  }

  mkdirSync(dirname(target), { recursive: true, mode: 0o700 })

  return target
}

/** 获取 Android 打包参数，旧快捷方式指向默认路径时跟随私有配置，显式自定义文件保持原样。
 * @param path 可选的显式配置路径，兼容迁移前快捷方式保存的项目内默认路径。
 */
export function mobilePackFile(path) {
  const legacy = join(projectRoot, 'apps/mobile/pack.android.local.json')

  if (path) {
    const source = resolve(path)
    const same =
      process.platform === 'win32'
        ? source.toLowerCase() === legacy.toLowerCase()
        : source === legacy

    if (!same) {
      return source
    }
  }

  return localConfigFile('pack.android.local.json', legacy)
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const commands = {
    'agent-env': () => agentEnvironmentFile(),
    'mobile-pack': () => mobilePackFile(process.argv[3]),
    directory: () => privateConfigDirectory(),
    anchor: () => privateConfigAnchor(),
    'follow-path': () => followPrivateConfigPath(process.argv[3]),
  }
  const command = commands[process.argv[2]]

  if (!command) {
    throw new Error('请指定 agent-env、mobile-pack 或 directory')
  }

  console.log(command())
}
