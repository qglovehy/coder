import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { CodexRpcClient } from '../codex/CodexRpcClient'
import { JsonLineBuffer } from '../codex/JsonLineBuffer'
import { resolveCodexBinary, sharedCodexSkillDirectory } from '../config/codex'
import type { CodexSkillsList } from '../codex/types'

/** 从桌面原生目录读取技能元数据，只发送初始化和技能扫描，不启动任务或读取账号。
 * @param cwd 已校验的项目目录，沿用 Codex 项目技能优先级。
 * @param environment 只用于确定本机 CLI 和桌面技能位置。
 */
export async function readDesktopSkills(
  cwd: string,
  environment = process.env,
): Promise<CodexSkillsList> {
  const home = environment.CODER_DESKTOP_HOME || join(homedir(), '.codex')

  if (!isAbsolute(home)) {
    throw new Error('CODER_DESKTOP_HOME 必须是绝对路径')
  }

  if (!existsSync(home)) {
    return {
      data: [
        {
          cwd,
          skills: [],
          errors: environment.CODER_DESKTOP_HOME
            ? [{ path: home, message: '配置的 Codex 桌面目录不存在：' + home }]
            : [],
        },
      ],
    }
  }
  const rpc = new CodexRpcClient()
  const child = spawn(
    resolveCodexBinary(environment),
    ['app-server', '--listen', 'stdio://'],
    {
      cwd,
      env: { ...environment, CODEX_HOME: home },
      windowsHide: true,
      stdio: 'pipe',
    },
  )
  let failure = ''
  const lines = new JsonLineBuffer((line) => rpc.handleLine(line))
  const timeout = setTimeout(() => {
    rpc.dispose('桌面技能扫描超时')

    child.kill()
  }, 15000)

  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    try {
      lines.push(chunk)
    } catch (cause) {
      rpc.dispose(
        cause instanceof Error ? cause.message : '桌面技能响应格式错误',
      )
    }
  })

  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    failure = (failure + chunk).slice(-1000)
  })

  child.on('error', (cause) => rpc.dispose(cause.message))

  child.stdin.on('error', (cause) => rpc.dispose(cause.message))

  child.on('close', () => rpc.dispose(failure || '桌面技能扫描进程已退出'))

  rpc.attachInput(child.stdin)

  try {
    await rpc.request('initialize', {
      clientInfo: { name: 'coder-skills-reader', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    })

    rpc.notify('initialized', {})

    return await rpc.request<CodexSkillsList>('skills/list', {
      cwds: [cwd],
      forceReload: true,
    })
  } finally {
    clearTimeout(timeout)

    rpc.dispose()

    child.stdin.end()

    child.kill()
  }
}

/** 将共享技能目录和桌面全局技能注册到当前 Codex 接入。 */
export class DesktopSkills {
  private roots = ''
  private pending?: Promise<void>
  private catalog?: Promise<CodexSkillsList>
  private observedFiles = new Map<string, string>()

  /** 通过当前 app-server 访问共享技能，并独立读取桌面技能。
   * @param rpc 代理当前账号的原生连接。
   * @param read 只读的桌面技能扫描函数。
   * @param sharedDirectory CodeR 用户技能的共享目录。
   */
  constructor(
    private rpc: CodexRpcClient,
    private read: (cwd: string) => Promise<CodexSkillsList> = readDesktopSkills,
    private sharedDirectory = sharedCodexSkillDirectory(),
  ) {}

  /** 新 app-server 握手后重新注册已有技能路径。 */
  resetRegistration() {
    this.roots = ''
  }

  /** 复用初始化读取的桌面全局目录，项目技能由代理按当前项目扫描。
   * @param cwd 初始化桌面扫描时的绝对工作目录。
   */
  async list(cwd: string) {
    if (
      [...this.observedFiles].some(
        ([path, version]) => this.fileVersion(path) !== version,
      )
    ) {
      this.catalog = undefined

      this.observedFiles.clear()
    }

    if (!this.catalog) {
      const request = this.read(cwd).then(({ data }) => {
        const catalog = data.map((entry) => ({
          ...entry,
          skills: entry.skills.filter(
            (skill) => skill.scope?.toLowerCase() !== 'repo',
          ),
        }))

        for (const { path } of catalog.flatMap(({ skills }) => skills)) {
          const version = this.fileVersion(path)

          if (version) {
            this.observedFiles.set(path, version)
          }
        }

        return { data: catalog }
      })

      this.catalog = request

      void request.catch(() => {
        this.catalog = undefined
      })
    }

    return this.catalog
  }

  /** 检测其他代理进程对桌面技能文件的替换或删除。
   * @param path 原生技能目录返回的文件路径。
   */
  private fileVersion(path: string) {
    try {
      const stats = statSync(path, { throwIfNoEntry: false })

      return stats ? [stats.ino, stats.mtimeMs, stats.size].join(':') : ''
    } catch {
      return ''
    }
  }

  /** 让 CLI 原生发现共享技能和已启用的桌面技能。
   * @param catalog 可用的桌面技能扫描结果。
   */
  async register(catalog?: CodexSkillsList) {
    const roots = [
      ...new Set([
        this.sharedDirectory,
        ...(catalog?.data || []).flatMap((entry) =>
          entry.skills
            .filter(
              (skill) =>
                skill.enabled &&
                skill.scope?.toLowerCase() !== 'repo' &&
                isAbsolute(skill.path),
            )
            .map((skill) => dirname(skill.path)),
        ),
      ]),
    ].sort()
    const key = JSON.stringify(roots)

    while (this.pending) {
      await this.pending
    }

    if (this.roots === key) {
      return
    }

    mkdirSync(this.sharedDirectory, { recursive: true, mode: 0o700 })

    const request = this.rpc
      .request('skills/extraRoots/set', { extraRoots: roots })
      .then(() => {
        this.roots = key
      })
      .finally(() => {
        if (this.pending === request) {
          this.pending = undefined
        }
      })

    this.pending = request

    await request
  }
}
