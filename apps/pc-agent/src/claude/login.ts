import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { loadAgentEnvironment } from '../config/loader'
import { claudeConfiguration } from './config'

/** Log in explicitly to the same private Claude directory used by its agent. */
function loginClaude() {
  loadAgentEnvironment()

  loadAgentEnvironment(new URL('../../.env.claude.local', import.meta.url))
  const configuration = claudeConfiguration(process.env, '')

  mkdirSync(configuration.cliDirectory, { recursive: true })
  const child = spawn(
    configuration.binary,
    [...configuration.binaryArgs, 'auth', 'login'],
    {
      env: configuration.environment,
      cwd: configuration.cliDirectory,
      stdio: 'inherit',
      shell: false,
    },
  )

  child.on('error', (error) => {
    console.error('Claude 独立登录失败：', error.message)

    process.exitCode = 1
  })

  child.on('exit', (code) => {
    process.exitCode = code ?? 1
  })
}

try {
  loginClaude()
} catch (cause) {
  console.error(
    'Claude 独立登录失败：',
    cause instanceof Error ? cause.message : String(cause),
  )

  process.exitCode = 1
}
