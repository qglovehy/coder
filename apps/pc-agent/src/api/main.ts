import { ApiConnectionStore } from './ApiConnectionStore'
import { apiConnectionEnvironment } from './environment'
import { startLocalChatBridge } from './localChatBridge'
import {
  privateConfigDirectory,
  loadLocalAgentEnvironment,
} from '../../../../config/local.mjs'

let closeLocalBridge: (() => void) | undefined

/** 读取私有 Key 后启动对应 CLI，密钥不出现在进程命令行中。 */
async function bootstrapApiConnection() {
  const store = new ApiConnectionStore()
  const connection = store.get(process.env.CODER_API_CONNECTION_ID)
  const provider = connection.type
  let runtimeConnection = connection

  if (
    provider === 'codex' &&
    connection.kind === 'local' &&
    connection.localProtocol === 'chat_completions'
  ) {
    const bridge = await startLocalChatBridge(connection)

    closeLocalBridge = bridge.close

    runtimeConnection = {
      ...connection,
      baseUrl: bridge.baseUrl,
      apiKey: bridge.apiKey,
    }

    process.once('exit', bridge.close)
  }

  if (provider === 'deepseek') {
    loadLocalAgentEnvironment(
      new URL('../../.env.deepseek.local', import.meta.url),
    )
  }

  const environment = apiConnectionEnvironment(
    runtimeConnection,
    privateConfigDirectory(),
    process.env,
    Number(process.env.CODER_API_PORT),
  )

  for (const name of Object.keys(process.env)) {
    if (!(name in environment)) {
      delete process.env[name]
    }
  }

  Object.assign(process.env, environment)

  if (provider === 'deepseek') {
    await import('../deepseek/main')
  } else if (provider === 'claude') {
    await import('../claude/main')
  } else if (provider === 'grok') {
    await import('../grok/main')
  } else if (provider === 'gemini') {
    await import('../gemini/main')
  } else {
    await import('../main')
  }
}

void bootstrapApiConnection().catch(() => {
  closeLocalBridge?.()

  console.error('自定义 API 接入启动失败，请检查私有接入配置和已安装的 CLI')

  process.exitCode = 1
})
