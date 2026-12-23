import { readFile } from 'node:fs/promises'
import type { CodexAdapter } from '../codex/CodexAdapter'
import { ProjectRegistry } from './ProjectRegistry'

export class ProjectDiscovery {
  private pending: Promise<ReturnType<ProjectRegistry['list']>> | null = null
  private fetchedAt = 0

  /** 补齐所有非归档主会话的目录，桌面元数据只作为名称补充。
   * @param adapter app-server 会话查询适配器。
   * @param registry 已配置及已发现的电脑项目。
   * @param desktopStatePath 可选桌面状态文件，无 GUI 或文件缺失也可发现历史项目。
   */
  constructor(
    private adapter: CodexAdapter,
    private registry: ProjectRegistry,
    private desktopStatePath?: string,
  ) {}

  /** 合并并发请求，短时间重连复用结果；手动刷新可强制重新分页。
   * @param forceReload 是否忽略短期缓存。
   */
  async list(forceReload = false) {
    if (this.pending) {
      return this.pending
    }

    if (!forceReload && Date.now() - this.fetchedAt < 30000) {
      return this.registry.list()
    }

    this.pending = this.scan()

    try {
      const result = await this.pending

      this.fetchedAt = Date.now()

      return result
    } finally {
      this.pending = null
    }
  }

  /** 分页发现历史目录，再读取桌面名称，拒绝重复游标造成的无限查询。 */
  private async scan() {
    const visited = new Set<string>()
    let cursor: string | undefined

    for (let page = 0; page < 500; page++) {
      const result = await this.adapter.threadList(undefined, cursor)

      for (const thread of result.data) {
        this.registry.discover(thread.cwd)
      }

      if (!result.nextCursor) {
        await this.importDesktopNames()

        return this.registry.list()
      }

      if (visited.has(result.nextCursor)) {
        throw new Error('Codex 会话分页游标重复，请更新 Codex 后重试')
      }

      visited.add(result.nextCursor)

      cursor = result.nextCursor
    }

    throw new Error('会话目录发现达到分页上限，请检查 Codex 分页结果后重试')
  }

  /** 只读取本地桌面项目名称和目录；不依赖 GUI 进程，也不修改桌面状态。 */
  private async importDesktopNames() {
    if (!this.desktopStatePath) {
      return
    }

    try {
      const state = JSON.parse(
        await readFile(this.desktopStatePath, 'utf8'),
      ) as {
        'project-order'?: string[]
        'electron-saved-workspace-roots'?: string[]
        'local-projects'?: Record<
          string,
          { name?: string; rootPaths?: string[] }
        >
      }

      const projects = state['local-projects'] || {}
      const ids = Array.isArray(state['project-order'])
        ? state['project-order']
        : Object.keys(projects)
      const orderedPaths: string[] = []

      for (const id of ids) {
        const project = projects[id]

        if (Array.isArray(project?.rootPaths)) {
          orderedPaths.push(
            ...project.rootPaths.filter((path) => typeof path === 'string'),
          )
        }
      }

      for (const project of Object.values(projects)) {
        if (
          typeof project.name !== 'string' ||
          !Array.isArray(project.rootPaths)
        ) {
          continue
        }

        for (const path of project.rootPaths) {
          if (typeof path === 'string') {
            this.registry.discover(path, project.name)
          }
        }
      }

      this.registry.importDesktopOrder(
        orderedPaths.length
          ? orderedPaths
          : state['electron-saved-workspace-roots'] || [],
      )
    } catch {
      // 桌面未安装、配置缺失或旧格式时仍使用 app-server 的历史目录。
    }
  }
}
