import { fileURLToPath } from 'node:url'
import type { CliProvider } from '@coder/protocol/apiConnections'
import { ManagedCliService, managedCliPort } from './ManagedCliService'

/** 合并各平台子代理的启动请求，失败清理后允许重试。
 * @param services 当前主代理拥有的子服务。
 */
export function managedCliStarter(
  services: Map<CliProvider, ManagedCliService>,
) {
  const pending = new Map<CliProvider, Promise<string>>()
  const started = new Set<CliProvider>()

  return (provider: CliProvider, start = true): Promise<string> => {
    const service = services.get(provider)

    if (!start || !service) {
      return Promise.resolve(service?.unavailable() || '')
    }

    if (started.has(provider) && service.exited) {
      pending.delete(provider)

      started.delete(provider)
    }

    if (!pending.has(provider)) {
      const task = Promise.resolve().then(() => service.start())

      pending.set(
        provider,
        task
          .then(() => {
            started.add(provider)

            return service.unavailable()
          })
          .catch(async (cause) => {
            try {
              service.stop()

              await service.waitForExit()
            } finally {
              pending.delete(provider)
            }

            throw cause
          }),
      )
    }

    return pending.get(provider)!.then(() => service.unavailable())
  }
}

/** 为原代理入口配置独立账号和 CLI 子服务，手机继续使用原地址。
 * @param environment 原代理加载后的环境变量。
 * @param token 原代理已有的手机口令。
 * @param port 原代理公开监听端口。
 */
export function managedCliServices(
  environment: NodeJS.ProcessEnv,
  token: string,
  port: number,
) {
  const enabled = environment.AGENT_MANAGED_CLIS || '1'
  const services = new Map<CliProvider, ManagedCliService>()
  const upstreams: Partial<Record<CliProvider, string>> = {}

  if (!['0', '1'].includes(enabled)) {
    throw new Error('AGENT_MANAGED_CLIS 必须是 0 或 1')
  }

  if (enabled === '0' || environment.AGENT_MANAGED_CHILD === '1') {
    return { services, upstreams }
  }

  const deepcodePort = managedCliPort(
    environment.DEEPCODE_MANAGED_PORT || '18792',
    'DEEPCODE_MANAGED_PORT',
    [port],
  )
  const codex2Port = managedCliPort(
    environment.CODEX2_MANAGED_PORT || '18793',
    'CODEX2_MANAGED_PORT',
    [port, deepcodePort],
  )
  const codex3Port = managedCliPort(
    environment.CODEX3_MANAGED_PORT || '18794',
    'CODEX3_MANAGED_PORT',
    [port, deepcodePort, codex2Port],
  )

  const grokPort = managedCliPort(
    environment.GROK_MANAGED_PORT || '18795',
    'GROK_MANAGED_PORT',
    [port, deepcodePort, codex2Port, codex3Port],
  )

  const claudePort = managedCliPort(
    environment.CLAUDE_MANAGED_PORT || '18789',
    'CLAUDE_MANAGED_PORT',
    [port, deepcodePort, codex2Port, codex3Port, grokPort],
  )
  const geminiPort = managedCliPort(
    environment.GEMINI_MANAGED_PORT || '18790',
    'GEMINI_MANAGED_PORT',
    [port, deepcodePort, codex2Port, codex3Port, grokPort, claudePort],
  )

  for (const [provider, internalPort] of [
    ['deepseek', deepcodePort],
    ['codex2', codex2Port],
    ['codex3', codex3Port],
    ['grok', grokPort],
    ['claude', claudePort],
    ['gemini', geminiPort],
  ] as const) {
    const key = provider === 'deepseek' ? 'DEEPCODE' : provider.toUpperCase()
    const env: NodeJS.ProcessEnv = {
      ...environment,
      AGENT_TOKEN: token,
      AGENT_MANAGED_CHILD: '1',
      ...(provider === 'codex2' || provider === 'codex3'
        ? {
            AGENT_PORT: String(internalPort),
            AGENT_MANAGED_CLIS: '0',
            CODER_CODEX_PROFILE: provider,
            CODER_HISTORY_SYNC_SECONDS: '0',
            OPENAI_API_KEY: '',
            CODEX_API_KEY: '',
            OPENAI_BASE_URL: '',
          }
        : {
            [key + '_AGENT_PORT']: String(internalPort),
            [key + '_AGENT_TOKEN']: token,
            [key + '_RELAY_URL']: '',
            [key + '_RELAY_SECRET']: '',
            ...(provider === 'claude'
              ? { CLAUDE_CODEX_URL: 'ws://127.0.0.1:' + port }
              : {}),
          }),
    }

    services.set(
      provider,
      new ManagedCliService(
        provider,
        fileURLToPath(
          new URL(
            provider === 'codex2' || provider === 'codex3'
              ? '../main.ts'
              : '../' + provider + '/main.ts',
            import.meta.url,
          ),
        ),
        env,
      ),
    )

    upstreams[provider] = 'ws://127.0.0.1:' + internalPort
  }

  return { services, upstreams }
}
