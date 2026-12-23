/** 停止明确归属旧配置目录的桌宠，不停止代理或其他安装。
 * @param workspace 当前安装目录。
 * @param directories 旧配置目录。
 * @param options 平台覆盖，供隔离测试使用。
 */
export function stopDesktopPets(
  workspace: string,
  directories: string[],
  options?: { platform?: NodeJS.Platform },
): Promise<void>
