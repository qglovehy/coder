import { execFile } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { promisify } from 'node:util'
import { launchWindowsDesktop } from './DesktopLauncher'
import {
  privateConfigDirectory,
  agentEnvironmentFile,
} from '../../../../config/local.mjs'

const execute = promisify(execFile)

/** 只公开配置位置，不读取或回传任何密钥。
 * @param platform 代理运行平台，用于关闭服务器桌面入口。
 */
export function localConfigurationStatus(platform = process.platform) {
  return {
    configurationDirectory: privateConfigDirectory(),
    configurationFile: agentEnvironmentFile(),
    desktopAvailable: platform === 'win32' || platform === 'darwin',
    ...(process.env.CODER_DOCKER === '1' ? { dockerAvailable: true } : {}),
  }
}

/** 按用户点击在电脑打开固定的配置目录，不接受客户端提供路径。 */
export async function openLocalConfiguration() {
  if (process.platform === 'linux') {
    throw new Error(
      'Linux 服务器不打开桌面目录，请复制配置路径后通过 SSH 编辑。',
    )
  }

  const directory = privateConfigDirectory()

  mkdirSync(directory, { recursive: true, mode: 0o700 })

  try {
    if (process.platform === 'win32') {
      await launchWindowsDesktop('configuration')
    } else {
      await execute(
        process.platform === 'darwin' ? 'open' : 'xdg-open',
        [directory],
        { timeout: 10000 },
      )
    }
  } catch {
    throw new Error(
      '无法打开电脑上的配置目录，请确认已登录电脑桌面；也可复制配置路径手动打开',
    )
  }

  return localConfigurationStatus()
}
