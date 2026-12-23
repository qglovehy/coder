import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { AcpConfiguration } from '../acp/types'
import { geminiBinary } from './config'

import { spawn } from 'node:child_process'
import { HeadlessLogin } from '../services/HeadlessLogin'

export class GeminiHeadlessLogin extends HeadlessLogin {
  /** 保持接入的登录目录与启动参数相互独立。
   * @param configuration 当前 CLI 配置。
   * @param launch 进程启动函数。
   */
  constructor(configuration: AcpConfiguration, launch = spawn) {
    super(
      'gemini',
      configuration,
      () => {
        const program = geminiBinary(configuration.environment)
        const folder = join(configuration.cliDirectory, '.gemini')
        const file = join(folder, 'settings.json')
        const settings = existsSync(file)
          ? JSON.parse(readFileSync(file, 'utf8'))
          : {}

        settings.security = {
          ...settings.security,
          auth: { ...settings.security?.auth, selectedType: 'oauth-personal' },
        }

        settings.ui = { theme: 'Default', ...settings.ui }

        mkdirSync(folder, { recursive: true, mode: 0o700 })

        writeFileSync(file + '.next', JSON.stringify(settings), { mode: 0o600 })

        renameSync(file + '.next', file)

        return [
          program.binary,
          ...program.binaryArgs,
          '--screen-reader',
          '--skip-trust',
        ]
      },
      launch,
    )
  }
}
