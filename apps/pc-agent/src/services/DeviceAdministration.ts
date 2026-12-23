import { desktopMode } from '../../../../scripts/desktop-mode.mjs'
import { privateConfigDirectory } from '../../../../config/local.mjs'
import { AgentStartup } from './AgentStartup'
import { Uninstaller } from './Uninstaller'
import {
  serverProjectDirectoryStatus,
  setServerProjectDirectory,
} from '../project/ServerProjectDirectory'

const actions = new Set([
  'device.desktopMode',
  'device.setDesktopMode',
  'device.startupStatus',
  'device.setStartup',
  'device.openUninstaller',
  'device.serverProjectDirectory',
  'device.setServerProjectDirectory',
])

/** 管理安装生命周期；与 CLI 路由、会话选择及聊天状态保持独立。 */
export class DeviceAdministration {
  private startup = new AgentStartup()
  private uninstaller = new Uninstaller()
  /** 返回系统配置操作状态。 */
  get busy() {
    return this.startup.busy
  }

  /** 判断请求是否属于安装与设备维护领域。
   * @param action 已认证请求的协议动作。
   */
  supports(action: string) {
    return actions.has(action)
  }

  /** 执行维护操作，不接收或修改聊天会话状态。
   * @param action 固定的维护协议动作。
   * @param payload 对应操作的配置参数。
   */
  execute(action: string, payload: unknown) {
    switch (action) {
      case 'device.desktopMode':
        return desktopMode(privateConfigDirectory(), process.platform)
      case 'device.setDesktopMode':
        return desktopMode(
          privateConfigDirectory(),
          process.platform,
          (payload as { enabled?: unknown } | null)?.enabled,
        )
      case 'device.startupStatus':
        return this.startup.status()
      case 'device.setStartup':
        return this.startup.set(
          (payload as { enabled?: unknown } | null)?.enabled,
        )
      case 'device.serverProjectDirectory':
        return serverProjectDirectoryStatus()
      case 'device.setServerProjectDirectory':
        return setServerProjectDirectory(
          (payload as { path?: unknown } | null)?.path,
        )
      case 'device.openUninstaller':
        return this.uninstaller.open()
      default:
        throw new Error('不支持的设备维护操作')
    }
  }
}
