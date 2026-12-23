import { writePrivateJson } from './privateJson'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { RemotePermissionMode } from '@coder/protocol/remote'

/** 校验会话权限，未设置的旧会话保持默认完全访问。
 * @param value 持久配置或请求中的权限标识。
 */
export function permissionMode(value: unknown): RemotePermissionMode {
  if (value === undefined) {
    return 'full'
  }

  if (value !== 'full' && value !== 'ask') {
    throw new Error('无效的会话权限设置')
  }

  return value
}

/** 为不由代理保存全文的 Codex 会话持久化权限，各账号使用独立文件。 */
export class ThreadPermissions {
  private modes: Record<string, RemotePermissionMode> = Object.create(null)

  /** 加载权限文件；未提供路径时仅保存在内存，适用于隔离测试。
   * @param path 当前账号专用的权限文件路径。
   */
  constructor(private path?: string) {
    if (path && existsSync(path)) {
      const stored: unknown = JSON.parse(readFileSync(path, 'utf8'))

      if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
        throw new Error('会话权限文件格式无效')
      }

      for (const [id, mode] of Object.entries(stored)) {
        this.modes[id] = permissionMode(mode)
      }
    }
  }

  /** 读取当前会话权限。
   * @param id 已校验归属的会话标识。
   */
  get(id: string) {
    return this.modes[id] || 'full'
  }

  /** 先原子保存再更新内存，写入失败不宣称设置成功。
   * @param id 已校验归属的空闲会话标识。
   * @param value 选定的权限模式。
   */
  set(id: string, value: unknown) {
    const mode = permissionMode(value ?? null)
    const next = { ...this.modes, [id]: mode }

    if (this.path) {
      mkdirSync(dirname(this.path), { recursive: true })

      writePrivateJson(this.path, next)
    }

    this.modes = Object.assign(Object.create(null), next)

    return mode
  }
}
