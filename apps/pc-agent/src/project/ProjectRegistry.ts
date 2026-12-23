import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, resolve } from 'node:path'
import type { RemoteProject } from '@coder/protocol/remote'
import { followPrivateConfigPath } from '../../../../config/local.mjs'
import { assistantWorkProject } from '../../../../packages/feature-catalog/src/workspace'

export interface ProjectConfig extends RemoteProject {
  path: string
}

/** 按电脑系统的大小写规则生成目录比较键。
 * @param path 电脑上的项目路径。
 */
function pathKey(path: string) {
  const absolute = resolve(path)

  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

export class ProjectRegistry {
  private projects = new Map<string, ProjectConfig>()
  private directories = new Map<string, string>()
  private saved: ProjectConfig[] = []
  private manualOrder: string[] = []
  private desktopOrder: string[] = []
  private hiddenPaths = new Set<string>()

  /** 加载配置和手机添加的目录；发现历史项目时无需改动桌面配置。
   * @param projects 电脑初始项目配置。
   * @param storagePath 手机添加项目的独立持久化文件，测试时可省略。
   */
  constructor(
    projects: ProjectConfig[],
    private storagePath?: string,
  ) {
    for (const project of projects) {
      this.register(project)
    }

    if (storagePath && existsSync(storagePath)) {
      const saved = JSON.parse(
        readFileSync(storagePath, 'utf8'),
      ) as ProjectConfig[]

      if (!Array.isArray(saved)) {
        throw new Error('手机项目配置格式无效')
      }

      for (const project of saved) {
        this.register(project)
      }

      this.saved = saved
    }

    if (storagePath && existsSync(storagePath + '.order.json')) {
      const order = JSON.parse(
        readFileSync(storagePath + '.order.json', 'utf8'),
      )

      if (Array.isArray(order) && order.every((id) => typeof id === 'string')) {
        this.manualOrder = [...new Set(order)]
      }
    }

    if (storagePath && existsSync(storagePath + '.hidden.json')) {
      const hidden = JSON.parse(
        readFileSync(storagePath + '.hidden.json', 'utf8'),
      )

      if (
        !Array.isArray(hidden) ||
        !hidden.every((path) => typeof path === 'string' && isAbsolute(path))
      ) {
        throw new Error('已移除项目配置格式无效')
      }

      this.hiddenPaths = new Set(
        hidden.map((path) => pathKey(followPrivateConfigPath(path))),
      )
    }
  }

  /** 注册项目并按目录去重。
   * @param project 经过配置加载或发现的本地项目。
   */
  private register(project: ProjectConfig) {
    if (!project.id || !project.name || !isAbsolute(project.path)) {
      throw new Error('项目配置需要标识、名称和电脑绝对路径')
    }
    const path = resolve(followPrivateConfigPath(project.path))
    const key = pathKey(path)
    const existingId = this.directories.get(key)
    const assistantPath = this.assistantWorkDirectory()

    if (
      project.id === assistantWorkProject.id ||
      key === pathKey(assistantPath)
    ) {
      const work = { ...assistantWorkProject, path: assistantPath }

      if (existingId && existingId !== work.id) {
        this.projects.delete(existingId)
      }

      this.projects.set(work.id, work)

      this.directories.set(pathKey(assistantPath), work.id)

      return work
    }

    if (
      project.id === 'general-chat' ||
      key === pathKey(this.chatDirectory())
    ) {
      const chat = {
        id: 'general-chat',
        name: '聊天',
        path,
      }

      for (const id of [existingId, project.id]) {
        if (id && id !== chat.id) {
          this.projects.delete(id)
        }
      }

      this.projects.set(chat.id, chat)

      this.directories.set(key, chat.id)

      return chat
    }

    if (existingId) {
      const existing = this.projects.get(existingId)!

      existing.name = project.name

      return existing
    }
    const normalized = { ...project, path }

    this.projects.set(project.id, normalized)

    this.directories.set(key, project.id)

    return normalized
  }

  /** 返回独立聊天使用的专用目录。 */
  private chatDirectory() {
    return (
      this.projects.get('general-chat')?.path ||
      resolve(
        this.storagePath
          ? dirname(this.storagePath)
          : resolve(homedir(), '.coder'),
        'chats',
      )
    )
  }

  /** 保留任务产出，与只用于一次模型请求的临时子目录分开。 */
  private assistantWorkDirectory() {
    return resolve(this.chatDirectory(), 'assistant-workspace', 'tasks')
  }

  /** 领取独立任务后才准备小R的专用工作目录。 */
  ensureAssistantWorkspace(): ProjectConfig {
    const path = this.assistantWorkDirectory()

    mkdirSync(path, { recursive: true, mode: 0o700 })
    const project = { ...assistantWorkProject, path }

    if (
      !this.saved.some(
        (entry) => entry.id === project.id && entry.path === path,
      )
    ) {
      const saved = [
        ...this.saved.filter(
          (entry) =>
            entry.id !== project.id && pathKey(entry.path) !== pathKey(path),
        ),
        project,
      ]

      if (this.storagePath) {
        this.saveFile(this.storagePath, saved)
      }

      this.saved = saved
    }

    return { ...this.register(project) }
  }

  /** 创建独立聊天目录并持久保存分类，重复调用复用同一目录。 */
  ensureChat(): ProjectConfig {
    const path = this.chatDirectory()

    mkdirSync(path, { recursive: true })

    const project = { id: 'general-chat', name: '聊天', path }
    const saved = [
      ...this.saved.filter(
        (entry) =>
          entry.id !== project.id && pathKey(entry.path) !== pathKey(path),
      ),
      project,
    ]

    if (this.storagePath) {
      this.saveFile(this.storagePath, saved)
    }

    this.saved = saved

    const registered = this.register(project)

    this.add(path, registered.name)

    return { ...registered }
  }

  /** 返回已认证手机可选择的项目及电脑路径。
   * @param includeHidden 是否包含已移除项目，用于保留历史会话访问。
   */
  list(includeHidden = false): ProjectConfig[] {
    const order = this.manualOrder.length ? this.manualOrder : this.desktopOrder
    const ranks = new Map(order.map((id, index) => [id, index]))

    return [...this.projects.values()]
      .filter(
        (project) =>
          includeHidden ||
          (project.id !== assistantWorkProject.id &&
            !this.hiddenPaths.has(pathKey(project.path))),
      )
      .sort(
        (left, right) =>
          (ranks.get(left.id) ?? Infinity) - (ranks.get(right.id) ?? Infinity),
      )
      .map((project) => ({ ...project }))
  }

  /** 按统一路径规则查找项目，兼容分隔符、末尾斜杠和 Windows 大小写。
   * @param path 原生历史返回的电脑目录。
   */
  projectForPath(path: string) {
    const project = this.projects.get(this.directories.get(pathKey(path)) || '')

    return project ? { ...project } : undefined
  }

  /** 导出完整目录及隐藏状态，供主代理迁移原生历史。 */
  catalog() {
    return this.list(true).map((project) => ({
      ...project,
      hidden:
        project.id === assistantWorkProject.id ||
        this.hiddenPaths.has(pathKey(project.path)),
    }))
  }

  /** 按历史会话目录补全项目，使用稳定标识并保留手机设置的名称。
   * @param path app-server 返回的电脑工作目录。
   * @param name 桌面项目名称，省略时使用目录名称。
   */
  discover(path: string, name?: string) {
    if (!path || !isAbsolute(path)) {
      return
    }
    const key = pathKey(path)
    const existingId = this.directories.get(key)

    if (existingId) {
      if (
        name &&
        existingId !== 'general-chat' &&
        !this.saved.some((project) => pathKey(project.path) === key)
      ) {
        this.projects.get(existingId)!.name = name
      }

      return
    }

    this.register({
      id:
        'directory-' +
        createHash('sha256').update(key).digest('hex').slice(0, 24),
      name: name || basename(resolve(path)) || resolve(path),
      path,
    })
  }

  /** 在统一目录中持久化发现的项目，也保留暂时不可访问的历史目录。
   * @param path 经过原生历史发现的电脑绝对目录。
   * @param name 来源提供的展示名称，已有手工名称优先。
   */
  remember(path: string, name?: string) {
    this.discover(path, name)
    const key = pathKey(path)
    const project = this.projects.get(this.directories.get(key) || '')

    if (!project || this.saved.some((entry) => pathKey(entry.path) === key)) {
      return
    }
    const saved = [...this.saved, { ...project }]

    if (this.storagePath) {
      this.saveFile(this.storagePath, saved)
    }

    this.saved = saved
  }

  /** 添加电脑目录，校验后原子保存；重复选择同一目录直接复用项目。
   * @param path 手机选择或填写的电脑绝对路径。
   * @param name 手机填写的项目名称。
   */
  add(path: string, name: string): ProjectConfig {
    if (!isAbsolute(path) || path.length > 2048 || path.includes('\0')) {
      throw new Error('请输入电脑上的有效绝对目录')
    }

    if (!name.trim() || name.trim().length > 100) {
      throw new Error('项目名称需要 1 到 100 个字符')
    }

    if (!existsSync(path) || !statSync(path).isDirectory()) {
      throw new Error('电脑目录不存在或不是文件夹')
    }
    const key = pathKey(path)
    const existing = this.projects.get(this.directories.get(key) || '')

    if (existing) {
      return this.reveal(existing.id)
    }
    const isChat = key === pathKey(this.chatDirectory())
    const project = {
      id: isChat
        ? 'general-chat'
        : 'directory-' +
          createHash('sha256').update(key).digest('hex').slice(0, 24),
      name: isChat ? '聊天' : name.trim(),
      path: resolve(path),
    }
    const saved = [...this.saved, project]
    const order = [project.id, ...this.list().map((item) => item.id)]
    const hidden = new Set(this.hiddenPaths)

    hidden.delete(key)

    if (this.storagePath) {
      // 先保存顺序；若项目保存失败，未注册的标识不会影响已有项目排序。
      this.saveFile(this.storagePath + '.order.json', order)

      this.saveFile(this.storagePath, saved)

      if (this.hiddenPaths.has(key)) {
        this.saveFile(this.storagePath + '.hidden.json', [...hidden])
      }
    }

    this.saved = saved

    this.hiddenPaths = hidden

    this.register(project)

    this.manualOrder = order

    return { ...project }
  }

  /** 重新显示已知项目，历史目录暂不可访问时也可以恢复可见性。
   * @param id 统一工作区中的项目标识。
   */
  reveal(id: string): ProjectConfig {
    const project = this.projects.get(id)

    if (!project) {
      throw new Error('项目不存在，请刷新后重试')
    }
    const key = pathKey(project.path)

    if (this.hiddenPaths.has(key)) {
      const hidden = new Set(this.hiddenPaths)

      hidden.delete(key)

      if (this.storagePath) {
        this.saveFile(this.storagePath + '.hidden.json', [...hidden])
      }

      this.hiddenPaths = hidden
    }

    return { ...project }
  }

  /** 原子保存项目元数据，写入成功后调用方才更新内存。
   * @param file 项目内的配置文件路径。
   * @param data 要持久化的可序列化数据。
   */
  private saveFile(file: string, data: unknown) {
    const temporary = file + '.' + randomUUID() + '.tmp'

    try {
      writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', 'utf8')

      renameSync(temporary, file)
    } finally {
      rmSync(temporary, { force: true })
    }
  }

  /** 修改项目展示名称，不改动电脑目录及历史记录。
   * @param id 要修改的项目标识。
   * @param name 新的中文或其他语言项目名称。
   */
  rename(id: string, name: string): ProjectConfig {
    const existing = this.projects.get(id)

    if (!existing) {
      throw new Error('项目不存在')
    }

    if (!name.trim() || name.trim().length > 100) {
      throw new Error('项目名称需要 1 到 100 个字符')
    }
    const project = { ...existing, name: name.trim() }
    const saved = [
      ...this.saved.filter(
        (item) => pathKey(item.path) !== pathKey(project.path),
      ),
      project,
    ]

    if (this.storagePath) {
      this.saveFile(this.storagePath, saved)
    }

    this.saved = saved

    existing.name = project.name

    return { ...project }
  }

  /** 保存手机端项目排序，多台手机通过同一电脑代理共享。
   * @param ids 所有已知项目的完整无重复顺序。
   */
  reorder(ids: unknown): ProjectConfig[] {
    const visibleIds = new Set(this.list().map((project) => project.id))

    if (
      !Array.isArray(ids) ||
      ids.length !== visibleIds.size ||
      !ids.every((id) => typeof id === 'string' && visibleIds.has(id)) ||
      new Set(ids).size !== ids.length
    ) {
      throw new Error('项目顺序已变化，请刷新后再调整')
    }

    if (this.storagePath) {
      this.saveFile(this.storagePath + '.order.json', ids)
    }

    this.manualOrder = [...ids]

    return this.list()
  }

  /** 从项目列表持久移除目录，保留电脑文件和历史会话的归属信息。
   * @param id 要移除的项目标识。
   */
  remove(id: string): ProjectConfig[] {
    const project = this.projects.get(id)

    if (!project) {
      throw new Error('项目不存在，请刷新后重试')
    }
    const hidden = new Set(this.hiddenPaths)

    hidden.add(pathKey(project.path))

    if (this.storagePath) {
      this.saveFile(this.storagePath + '.hidden.json', [...hidden])
    }

    this.hiddenPaths = hidden

    return this.list()
  }

  /** 读取桌面项目目录的顺序，已有手机手动排序时保留手动设置。
   * @param paths 桌面端按显示顺序保存的目录列表。
   */
  importDesktopOrder(paths: string[]) {
    this.desktopOrder = paths
      .map((path) => this.directories.get(pathKey(path)))
      .filter((id): id is string => Boolean(id))
  }

  /** 将项目标识解析为电脑路径，历史列表可读取已迁走目录的记录。
   * @param id 请求中的项目标识。
   * @param requireDirectory 是否要求工作目录仍然存在。
   */
  resolve(id: string, requireDirectory = true) {
    const project = this.projects.get(id)

    if (
      !project ||
      (requireDirectory &&
        (!existsSync(project.path) || !statSync(project.path).isDirectory()))
    ) {
      throw new Error('项目不存在或电脑目录不可访问，请检查目录')
    }

    return project.path
  }

  /** 确认会话属于请求中的项目。
   * @param projectId 电脑项目标识。
   * @param cwd app-server 返回的实际工作目录。
   */
  assertThread(projectId: string, cwd: string) {
    if (pathKey(this.resolve(projectId, false)) !== pathKey(cwd)) {
      throw new Error('该会话不属于当前项目')
    }
  }
}
