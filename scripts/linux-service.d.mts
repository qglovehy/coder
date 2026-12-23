/** 安排当前安装的 systemd 重启；独立后台安装返回 false。
 * @param workspace 当前 CodeR 安装目录。
 * @param environment 当前代理的启动环境。
 * @param options 可替换的控制组快照和命令执行器。
 */
export function scheduleLinuxAgentRestart(
  workspace: string,
  environment?: NodeJS.ProcessEnv,
  options?: {
    cgroup?: string
    execute?: (
      program: string,
      args: string[],
      options: { timeout: number },
    ) => Promise<{ stdout: string }>
  },
): Promise<boolean>
