import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { loadAgentEnvironment } from '../config/loader'
import { geminiConfiguration } from './config'

/** 在可见终端登录 Gemini 独立配置，不把凭据交给手机。 */
function loginGemini() {
  loadAgentEnvironment()

  loadAgentEnvironment(new URL('../../.env.gemini.local', import.meta.url))
  const configuration = geminiConfiguration(process.env, 'login-only')

  mkdirSync(configuration.cliDirectory, { recursive: true })

  console.log('Gemini 独立 HOME: ' + configuration.cliDirectory)
  const child = spawn(configuration.binary, configuration.binaryArgs, {
    cwd: configuration.cliDirectory,
    env: configuration.environment,
    stdio: 'inherit',
    windowsHide: false,
  })

  child.once('error', (cause) => {
    console.error('Gemini 登录入口启动失败：' + cause.message)

    process.exitCode = 1
  })

  child.once('exit', (code, signal) => {
    process.exitCode = signal ? 1 : (code ?? 1)
  })
}

try {
  loginGemini()
} catch (cause) {
  console.error(cause instanceof Error ? cause.message : String(cause))

  process.exitCode = 1
}
