import { startAcpAgent } from '../acp/startAcpAgent'
import { grokConfiguration } from './config'
import { AcpAdapter } from '../acp/AcpAdapter'
import { grokDriver } from './driver'
import { GrokAuthentication } from './GrokAuthentication'
import { GrokUsage } from './GrokUsage'

startAcpAgent({
  provider: 'grok',
  label: 'Grok',
  checkLogin: true,
  configure: grokConfiguration,
  connect: (configuration, sessions) => {
    const adapter = new AcpAdapter(configuration, sessions, grokDriver)
    const authentication = new GrokAuthentication(configuration, () =>
      adapter.authenticate(),
    )

    return {
      adapter,
      close: () => authentication.close(),
      services: {
        usage: new GrokUsage(() =>
          adapter.readAccountExtension('_x.ai/billing'),
        ),
        authentication: {
          read: () => authentication.read(),
          login: () => authentication.login(),
          logout: () => authentication.logout(),
        },
      },
    }
  },
  reportFailure: (message) =>
    console.error(message + '；请在 CLI 菜单中选择 Grok 完成登录后重试'),
})
