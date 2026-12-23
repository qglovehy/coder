import { startAcpAgent } from '../acp/startAcpAgent'
import { deepcodeConfiguration } from './config'
import { DeepCodeAdapter } from './DeepCodeAdapter'
import { DeepCodeUsage } from './DeepCodeUsage'

startAcpAgent({
  provider: 'deepseek',
  label: 'Deep Code',
  checkLogin: false,
  configure: deepcodeConfiguration,
  connect: (configuration, sessions) => {
    const adapter = new DeepCodeAdapter(configuration, sessions)
    const usage = process.env.CODER_API_CONNECTION_ID
      ? undefined
      : new DeepCodeUsage(configuration)

    return {
      adapter,
      services: {
        authentication: usage
          ? {
              read: () => usage.readAuthentication(),
              login: () => usage.readAuthentication(),
              logout: () => usage.logout(),
              configure: (payload) => {
                if (adapter.busy()) {
                  throw new Error('请先结束 Deep Code 任务再修改账号配置')
                }

                return usage.configure(payload)
              },
            }
          : undefined,
        usage,
      },
    }
  },
  reportFailure: (message) =>
    console.error(
      message +
        '；请在工作区的 Deep Code 配置引导中填写 API Key，或检查安装和电脑配置',
    ),
})
