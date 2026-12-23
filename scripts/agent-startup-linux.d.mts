import type { AgentStartupStatus } from '@coder/protocol/agentStartup'

/** 读取或切换当前安装的 Linux 开机启动设置。
 * @param action 查询、启用或关闭。
 * @param options 当前安装的工作目录、配置目录和启动运行时。
 */
export function linuxAgentStartup(
  action: string,
  options: {
    workspace: string
    directory: string
    runtime: string
    codexHome?: string
  },
): Promise<AgentStartupStatus>
