import { fileURLToPath } from 'node:url'
import { privateConfigAnchor } from '../../../config/local.mjs'

/** 给 CLI 注册统一插件 MCP 桥，不修改用户自己的 MCP 配置。
 * @param directory 插件配置目录入口。
 */
export function pluginServers(directory = privateConfigAnchor()) {
  return {
    coder_plugins: {
      command: process.execPath,
      args: [fileURLToPath(new URL('./mcp-bridge.mjs', import.meta.url))],
      env: { CODER_CONFIG_DIR: directory },
    },
  }
}

/** 将插件桥适配为 Codex 的启动参数。
 * @param directory 插件配置目录入口。
 */
export function pluginArguments(directory?: string) {
  const { command, args, env } = pluginServers(directory).coder_plugins

  return [
    '--config',
    'mcp_servers.coder_plugins={' +
      'command=' +
      JSON.stringify(command) +
      ',args=' +
      JSON.stringify(args) +
      ',env={CODER_CONFIG_DIR=' +
      JSON.stringify(env.CODER_CONFIG_DIR) +
      '}}',
  ]
}

/** 将统一插件入口转换为 ACP 的服务声明。 */
export function pluginAcpServers() {
  return Object.entries(pluginServers()).map(([name, server]) => ({
    name,
    ...server,
    env: Object.entries(server.env).map(([name, value]) => ({ name, value })),
  }))
}
