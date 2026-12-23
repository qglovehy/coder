import { randomUUID } from 'node:crypto'
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'
import type { BuiltinCliProvider } from '@coder/protocol/apiConnections'
import type { CliStartupStatus } from '@coder/protocol/cliStartup'

/** 持久化 Linux 主代理在下次启动时预加载的内置接入。 */
export class CliStartup {
  /** 确定配置位置和当前代理支持的接入。
   * @param file 主代理私有配置目录中的配置文件。
   * @param managed 当前入口支持的内置接入，包含可稍后安装的 CLI。
   * @param local 当前入口的主 Codex 账号。
   */
  constructor(
    private file: string,
    private managed: BuiltinCliProvider[],
    private local: BuiltinCliProvider = 'codex',
  ) {}

  /** 读取保存的选择，首次使用默认预加载 Codex 1。 */
  selected(): BuiltinCliProvider[] {
    try {
      const value: unknown = JSON.parse(readFileSync(this.file, 'utf8'))

      if (
        !Array.isArray(value) ||
        !value.every((provider) => typeof provider === 'string')
      ) {
        throw new Error('预启动配置格式无效')
      }

      const selected = this.managed.filter((provider) =>
        value.includes(provider),
      )

      return selected.length ? selected : [this.local]
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') {
        return [this.local]
      }

      throw new Error('无法读取 CLI 预启动设置', { cause })
    }
  }

  /** 原子保存下次代理启动时使用的内置接入名单。
   * @param available 当前已启用的内置接入。
   * @param providers 本次提交的完整预启动名单。
   */
  save(available: BuiltinCliProvider[], providers: unknown): CliStartupStatus {
    if (
      !Array.isArray(providers) ||
      !providers.every((provider) => available.includes(provider))
    ) {
      throw new Error('请选择当前服务器可用的内置 CLI')
    }
    const selected = available.filter((provider) =>
      providers.includes(provider),
    )

    if (!selected.length) {
      throw new Error('至少保留一个 CLI')
    }
    const temporary = this.file + '.' + randomUUID() + '.tmp'

    mkdirSync(dirname(this.file), { mode: 0o700, recursive: true })

    try {
      writeFileSync(temporary, JSON.stringify(selected), {
        flag: 'wx',
        mode: 0o600,
      })

      renameSync(temporary, this.file)
    } finally {
      rmSync(temporary, { force: true })
    }

    return { supported: true, available, providers: selected }
  }
}
