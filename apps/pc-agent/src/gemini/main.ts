import { startAcpAgent } from '../acp/startAcpAgent'
import { geminiConfiguration } from './config'
import { AcpAdapter } from '../acp/AcpAdapter'
import { geminiDriver } from './driver'
import { GeminiAuthentication } from './GeminiAuthentication'

startAcpAgent({
  provider: 'gemini',
  label: 'Gemini',
  checkLogin: true,
  configure: geminiConfiguration,
  connect: (configuration, sessions) => {
    const adapter = new AcpAdapter(configuration, sessions, geminiDriver)
    const authentication = process.env.CODER_API_CONNECTION_ID
      ? undefined
      : new GeminiAuthentication(configuration, () => adapter.authenticate())

    return {
      adapter,
      close: () => authentication?.close(),
      services: {
        authentication: authentication && {
          read: () => authentication.read(),
          login: () => authentication.login(),
          logout: () => authentication.logout(),
          ...(process.platform === 'linux'
            ? { configure: (value: unknown) => authentication.configure(value) }
            : {}),
        },
      },
    }
  },
  reportFailure: () =>
    console.error('Gemini 初始化失败，请检查 CLI 授权或 API 接入配置'),
})
