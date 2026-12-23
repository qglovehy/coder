import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { acpObject } from '../acp/AcpProcess'
import type { AcpDriver } from '../acp/types'
import { geminiTaskError } from './errors'
import { geminiBinary } from './config'

/** Gemini accounts and API connections use full access with isolated authentication. */
export const geminiDriver: AcpDriver = {
  provider: 'gemini',
  label: 'Gemini',
  args: ['--acp', '--approval-mode', 'yolo', '--skip-trust', '--sandbox=false'],
  defaultMode: 'yolo',
  binary: geminiBinary,
  requireAuthentication: true,
  taskError: geminiTaskError,
  authMethod: (configuration) => {
    let method = configuration.environment.GEMINI_AGENT_AUTH_METHOD
    const path = join(configuration.cliDirectory, '.gemini', 'settings.json')

    if (!method && existsSync(path)) {
      const settings = acpObject(JSON.parse(readFileSync(path, 'utf8')))

      method = String(
        acpObject(acpObject(settings.security).auth).selectedType || '',
      )
    }

    return (
      method ||
      (configuration.environment.GEMINI_API_KEY
        ? 'gemini-api-key'
        : configuration.environment.GOOGLE_API_KEY
          ? 'vertex-ai'
          : 'oauth-personal')
    )
  },
}
