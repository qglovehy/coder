import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { StoredApiConnection } from './ApiConnectionStore'

/** 为 API Key 子进程隔离代理变量，主进程和账号 CLI 的环境照常保留。
 * @param environment 当前启动进程的继承环境。
 */
export function directApiEnvironment(
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(
      Object.entries(environment).filter(
        ([name]) =>
          !new RegExp(
            '^(?:(?:http|https|all|no|coder_host)_proxy|node_use_env_proxy)$',
            'i',
          ).test(name),
      ),
    ),
    NO_PROXY: '*,127.0.0.1,localhost,::1',
  }
}

/** 为单条 Key 生成隔离的 CLI 环境，不覆盖已有 CLI 的授权与配置。
 * @param connection 私有接入配置。
 * @param directory 电脑私有配置根目录。
 * @param inherited 不含本次密钥的继承环境。
 * @param port 此接入独占的本机端口。
 */
export function apiConnectionEnvironment(
  connection: StoredApiConnection,
  directory: string,
  inherited: NodeJS.ProcessEnv,
  port: number,
) {
  const env = directApiEnvironment(inherited)

  if (connection.kind === 'local') {
    env.NO_PROXY += ',' + new URL(connection.baseUrl).hostname
  }

  for (const name of Object.keys(env)) {
    if (
      new RegExp(
        '^(?:OPENAI_API_KEY$|OPENAI_BASE_URL$|DEEPCODE_(?:API_KEY|BASE_URL|MODEL|REASONING_EFFORT|THINKING_ENABLED)$|ANTHROPIC_|CLAUDE_CODE_|XAI_API_KEY$|GEMINI_(?!BIN$)|GOOGLE_(?:API_KEY$|GEMINI_|GENAI_|VERTEX_|CLOUD_|APPLICATION_CREDENTIALS$)|RELAY_)',
        'i',
      ).test(name)
    ) {
      delete env[name]
    }
  }
  const cli = join(directory, 'cli', connection.id)
  const data = join(directory, 'agent', connection.id)
  const provider = connection.type
  const apiKey =
    connection.apiKey || (connection.kind === 'local' ? 'local-model' : '')

  mkdirSync(cli, { recursive: true, mode: 0o700 })

  mkdirSync(data, { recursive: true, mode: 0o700 })

  Object.assign(env, {
    CODER_CONFIG_DIR: directory,
    AGENT_MANAGED_CHILD: '1',
    AGENT_MANAGED_CLIS: '0',
    CODER_API_CONNECTION_ID: connection.id,
    CODER_API_MODEL: connection.model,
    ...(connection.kind === 'local' ? { CODER_LOCAL_MODEL: '1' } : {}),
    CODER_HISTORY_SYNC_SECONDS: '0',
    RELAY_ENABLED: '0',
  })

  if (provider === 'deepseek') {
    Object.assign(env, {
      DEEPCODE_AGENT_PORT: String(port),
      DEEPCODE_AGENT_TOKEN: inherited.AGENT_TOKEN,
      DEEPCODE_AGENT_HOME: data,
      DEEPCODE_AGENT_CLI_HOME: cli,
      DEEPCODE_API_KEY: apiKey,
      DEEPCODE_BASE_URL: connection.baseUrl,
      DEEPCODE_MODEL: connection.model,
      DEEPCODE_RELAY_URL: '',
      DEEPCODE_RELAY_SECRET: '',
    })

    mkdirSync(join(cli, '.deepcode'), { recursive: true, mode: 0o700 })

    writeFileSync(
      join(cli, '.deepcode/settings.json'),
      JSON.stringify({
        model: connection.model,
        ...(connection.kind === 'local' && connection.contextWindow
          ? { contextWindow: connection.contextWindow }
          : {}),
        env: {
          API_KEY: apiKey,
          BASE_URL: connection.baseUrl,
          MODEL: connection.model,
        },
      }),
      { mode: 0o600 },
    )
  } else if (provider === 'gemini') {
    const url = new URL(connection.baseUrl)
    const version = new RegExp('\\/(v1(?:beta)?)\\/?$').exec(url.pathname)

    if (version) {
      url.pathname = url.pathname.slice(0, version.index)
    }

    Object.assign(env, {
      GEMINI_AGENT_PORT: String(port),
      GEMINI_AGENT_TOKEN: inherited.AGENT_TOKEN,
      GEMINI_AGENT_HOME: data,
      GEMINI_AGENT_CLI_HOME: cli,
      GEMINI_API_KEY: apiKey,
      GEMINI_MODEL: connection.model,
      GEMINI_AGENT_AUTH_METHOD: 'gemini-api-key',
      GOOGLE_GEMINI_BASE_URL: url.href.replace(new RegExp('\\/$'), ''),
      GOOGLE_GENAI_API_VERSION: version?.[1] || 'v1beta',
      ...(url.hostname !== 'generativelanguage.googleapis.com'
        ? { GEMINI_API_KEY_AUTH_MECHANISM: 'bearer' }
        : {}),
    })
  } else if (provider === 'claude') {
    const url = new URL(connection.baseUrl)
    const authKey =
      url.hostname === 'api.anthropic.com'
        ? 'ANTHROPIC_API_KEY'
        : 'ANTHROPIC_AUTH_TOKEN'

    Object.assign(env, {
      CLAUDE_AGENT_PORT: String(port),
      CLAUDE_AGENT_TOKEN: inherited.AGENT_TOKEN,
      CLAUDE_AGENT_HOME: data,
      CLAUDE_AGENT_CONFIG_DIR: cli,
      CLAUDE_CODEX_URL:
        'ws://127.0.0.1:' + (inherited.CODER_API_PARENT_PORT || '8787'),
      CLAUDE_RELAY_URL: '',
      CLAUDE_RELAY_SECRET: '',
      ANTHROPIC_BASE_URL: connection.baseUrl.replace(
        new RegExp('\\/v1\\/?$'),
        '',
      ),
      [authKey]: apiKey,
    })
  } else if (provider === 'grok') {
    Object.assign(env, {
      GROK_AGENT_PORT: String(port),
      GROK_AGENT_TOKEN: inherited.AGENT_TOKEN,
      GROK_AGENT_HOME: data,
      GROK_AGENT_CLI_HOME: cli,
      GROK_RELAY_URL: '',
      GROK_RELAY_SECRET: '',
      XAI_API_KEY: apiKey,
    })

    const directory = join(cli, '.grok')
    const endpoint = new URL(connection.baseUrl)
    const official =
      endpoint.hostname === 'api.x.ai' ||
      endpoint.hostname.endsWith('.api.x.ai')
    const backend =
      connection.localProtocol ?? (official ? 'responses' : 'chat_completions')

    if ((official || backend === 'messages') && endpoint.pathname === '/') {
      endpoint.pathname = '/v1'
    }
    const model = JSON.stringify(connection.model)

    mkdirSync(directory, { recursive: true, mode: 0o700 })

    writeFileSync(
      join(directory, 'config.toml'),
      '[models]\ndefault = ' +
        model +
        '\n[model.' +
        model +
        ']\nmodel = ' +
        model +
        '\nbase_url = ' +
        JSON.stringify(endpoint.href) +
        '\nenv_key = "XAI_API_KEY"\napi_backend = ' +
        JSON.stringify(backend) +
        (backend === 'messages'
          ? '\nextra_headers = { "anthropic-version" = "2023-06-01" }' +
            (endpoint.hostname === 'api.anthropic.com'
              ? '\nenv_http_headers = { "x-api-key" = "XAI_API_KEY" }'
              : '')
          : '') +
        (connection.kind === 'local' && connection.contextWindow
          ? '\ncontext_window = ' + connection.contextWindow
          : '') +
        '\n',
      { mode: 0o600 },
    )
  } else {
    Object.assign(env, {
      AGENT_PORT: String(port),
      CODER_CODEX_HOME: cli,
      CODEX_HOME: cli,
      OPENAI_API_KEY: apiKey,
    })

    writeFileSync(
      join(cli, 'config.toml'),
      'model = ' +
        JSON.stringify(connection.model) +
        '\nmodel_post_turn_compact_threshold_percent = 90' +
        (connection.kind === 'local'
          ? '\nmodel_context_window = ' +
            (connection.contextWindow || 32768) +
            '\nmodel_auto_compact_token_limit = ' +
            Math.floor((connection.contextWindow || 32768) * 0.8)
          : '') +
        (connection.kind === 'local' &&
        connection.localProtocol === 'chat_completions'
          ? '\nweb_search = "disabled"'
          : '') +
        '\nmodel_provider = "custom_api"\napproval_policy = "never"\nsandbox_mode = "danger-full-access"\ncli_auth_credentials_store = "file"\n[model_providers.custom_api]\nname = "Custom API"\nbase_url = ' +
        JSON.stringify(connection.baseUrl) +
        '\nwire_api = "responses"\nenv_key = "OPENAI_API_KEY"\n',
      { mode: 0o600 },
    )
  }

  return env
}
