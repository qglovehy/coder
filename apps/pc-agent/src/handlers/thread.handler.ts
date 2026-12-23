import type { CodexAdapter } from '../codex/CodexAdapter'

/**
 * 读取并规范化项目下的一页会话。
 * @param adapter Codex 协议适配器。
 * @param cwd 电脑端解析得到的项目目录。
 * @param projectId 手机使用的项目标识。
 * @param cursor 上一页会话游标，首次读取时省略。
 */
export async function listProjectThreads(
  adapter: CodexAdapter,
  cwd: string,
  projectId: string,
  cursor?: string,
) {
  const result = await adapter.threadList(cwd, cursor)

  return {
    threads: result.data.map((thread) => adapter.thread(thread, projectId)),
    nextCursor: result.nextCursor,
  }
}
