import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { homedir } from 'node:os'
import {
  followPrivateConfigPath,
  privateConfigDirectory,
} from '../../../../config/local.mjs'
import { computerUseInstructions } from './computerUse'
import {
  basename,
  delimiter,
  dirname,
  isAbsolute,
  join,
  normalize,
  sep,
} from 'node:path'

/** 解析代理独立的授权和历史目录，避免继承桌面端 CODEX_HOME。
 * @param environment 当前进程的环境变量。
 */
export function resolveAgentCodexHome(environment = process.env) {
  const profile = environment.CODER_CODEX_PROFILE
  const isolated = profile === 'codex2' || profile === 'codex3'
  const variable =
    profile === 'codex3'
      ? 'CODER_CODEX3_HOME'
      : profile === 'codex2'
        ? 'CODER_CODEX2_HOME'
        : 'CODER_CODEX_HOME'
  const codexHome =
    followPrivateConfigPath(environment[variable], environment) ||
    join(
      privateConfigDirectory(environment),
      'cli',
      isolated ? profile : 'codex',
    )

  if (!isAbsolute(codexHome)) {
    throw new Error(variable + ' 必须是绝对路径')
  }

  /** 比较目录的实际位置，包括已存在的目录链接。
   * @param directory 待比较的绝对目录。
   */
  function directoryIdentity(directory: string): string {
    if (!existsSync(directory) && dirname(directory) === directory) {
      throw new Error('Codex 数据目录所在磁盘不存在')
    }

    const path = existsSync(directory)
      ? realpathSync(directory)
      : join(directoryIdentity(dirname(directory)), basename(directory))

    return process.platform === 'win32' ? path.toLowerCase() : path
  }

  const desktopHome =
    environment.CODER_DESKTOP_HOME || join(homedir(), '.codex')

  if (!isAbsolute(desktopHome)) {
    throw new Error('CODER_DESKTOP_HOME 必须是绝对路径')
  }

  const target = directoryIdentity(normalize(codexHome))
  const sources = [
    desktopHome,
    join(homedir(), '.codex'),
    ...['codex', 'codex2', 'codex3']
      .filter((account) => account !== (isolated ? profile : 'codex'))
      .map((account) => {
        const envName =
          account === 'codex'
            ? 'CODER_CODEX_HOME'
            : account === 'codex2'
              ? 'CODER_CODEX2_HOME'
              : 'CODER_CODEX3_HOME'

        return (
          followPrivateConfigPath(environment[envName], environment) ||
          join(privateConfigDirectory(environment), 'cli', account)
        )
      }),
  ].map((path) => {
    if (!isAbsolute(path)) {
      throw new Error('Codex 账号授权目录必须是绝对路径')
    }

    return directoryIdentity(normalize(path))
  })

  if (
    sources.some(
      (source) =>
        source === target ||
        target.startsWith(source + sep) ||
        source.startsWith(target + sep),
    )
  ) {
    throw new Error(
      '代理授权目录不能与 Codex 桌面端或另一个 Codex 账号共用或嵌套，请修改 ' +
        variable,
    )
  }

  return normalize(codexHome)
}

/** 获取所有 CodeR Codex 接入共同使用的用户技能目录。
 * @param environment 当前代理的环境变量。
 */
export function sharedCodexSkillDirectory(environment = process.env) {
  return join(privateConfigDirectory(environment), 'skills')
}

/** 为 Codex 会话提供 CodeR 共享技能的写入目录。
 * @param instructions 用户已有的会话指令。
 * @param environment 启动当前 Codex 账号所用的环境变量。
 */
export function codexThreadInstructions(
  instructions?: string,
  environment = process.env,
) {
  const skillDirectory = join(
    sharedCodexSkillDirectory(environment),
    '<技能名>',
  )
  const skillInstructions =
    '在 CodeR 会话中创建用户技能时，默认把技能文件及随附资源保存到 CodeR 共享技能目录 ' +
    skillDirectory +
    ' 目录下，入口文件是 SKILL.md。' +
    '桌面 Codex 技能来自初始化时读取的桌面目录，供 CodeR 查找和使用。' +
    '除非用户明确指定桌面或项目位置，请始终将新技能创建到上述 CodeR 目录。'

  const combined = [instructions, skillInstructions]
    .filter(Boolean)
    .join('\n\n')

  return computerUseInstructions(combined) ?? combined
}

/** 使用指定 CLI、PATH 或桌面附带的 CLI，二进制位置与授权目录独立。
 * @param environment 当前进程的环境变量。
 */
export function resolveCodexBinary(environment = process.env) {
  if (environment.CODEX_BIN) {
    return followPrivateConfigPath(environment.CODEX_BIN, environment)
  }

  if (process.platform !== 'win32') {
    return 'codex'
  }

  for (const directory of (environment.PATH || '').split(delimiter)) {
    if (!directory.trim()) {
      continue
    }

    const candidate = join(directory, 'codex.exe')

    if (existsSync(candidate)) {
      return candidate
    }

    if (existsSync(join(directory, 'codex.cmd'))) {
      for (const packageRoot of [
        join(directory, 'node_modules/@openai/codex'),
        join(directory, 'node_modules/@openai/codex-win32-' + process.arch),
      ]) {
        const native = findNpmCodexExecutable(packageRoot)

        if (native) {
          return native
        }
      }
    }
  }

  const roots = [
    join(
      environment.CODER_DESKTOP_HOME || join(homedir(), '.codex'),
      'packages/app-server-daemon/releases',
    ),
    join(
      environment.LOCALAPPDATA || join(homedir(), 'AppData/Local'),
      'OpenAI/Codex/bin',
    ),
  ]

  for (const root of roots) {
    if (!existsSync(root)) {
      continue
    }

    const directories = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(root, entry.name))
      .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs)

    for (const directory of directories) {
      for (const candidate of [
        join(directory, 'bin/codex.exe'),
        join(directory, 'codex.exe'),
      ]) {
        if (existsSync(candidate)) {
          return candidate
        }
      }
    }
  }

  throw new Error(
    '找不到 Codex CLI，请安装 CLI，或在设置 → 电脑配置的 agent.env 中填写 CODEX_BIN 后重启',
  )
}

/** 寻找 npm 包内的原生程序，避免通过 cmd 启动带来窗口和转义问题。
 * @param directory 已识别的 Codex npm 包目录。
 * @param depth 有限遍历深度，不处理目录链接。
 */
function findNpmCodexExecutable(
  directory: string,
  depth = 0,
): string | undefined {
  if (!existsSync(directory) || depth > 9) {
    return
  }

  const candidate = join(directory, 'codex.exe')

  if (existsSync(candidate) && statSync(candidate).isFile()) {
    return candidate
  }

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      const executable = findNpmCodexExecutable(
        join(directory, entry.name),
        depth + 1,
      )

      if (executable) {
        return executable
      }
    }
  }
}

/** 创建独立授权目录；CLI 延迟到网关监听后解析，未安装时仍能打开设置。 */
export function configureAgentCodex() {
  const codexHome = resolveAgentCodexHome()

  mkdirSync(codexHome, { recursive: true })

  process.env.CODEX_HOME = codexHome
}
