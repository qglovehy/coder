import type { FeatureCall } from '../../../../packages/feature-catalog/src/index'
import type { RemoteSkillCatalog } from '@coder/protocol/remote'
import type { SkillManagement } from './SkillManagement'

/** 小R对共享技能的操作走已有的技能读写服务。 */
export class AssistantSkills {
  /** 绑定技能库及保存通知。
   * @param library 现有的 CodeR 技能管理。
   * @param writable 当前是否可保存配置。
   * @param changed 技能登记后刷新目录缓存并通知界面。
   */
  constructor(
    private library: Pick<SkillManagement, 'list' | 'save' | 'read'>,
    private writable: () => boolean,
    private changed: () => void,
  ) {}

  /** 为指挥官提供可复用的技能名称和用途。 */
  async catalog() {
    const { skills } = await this.library.list()

    return skills.slice(0, 120).map(({ name, description, source }) => ({
      name,
      description,
      source,
    }))
  }

  /** 保存并读回小R创建的共享技能。
   * @param args 已校验的新技能字段。
   */
  create(args: FeatureCall['args']) {
    if (!this.writable()) {
      throw new Error('存储操作正在进行，请稍后添加技能')
    }
    const saved = this.library.save(args)
    const registered = this.library.read(saved.id)

    if (
      registered.name !== args.name ||
      registered.source !== 'shared' ||
      !registered.body.trim()
    ) {
      throw new Error('未确认技能登记完成：' + args.name)
    }

    this.changed()

    return registered
  }

  /** 确认所需技能确实存在，仅补齐本次分工引用的缺失技能。
   * @param sequence 已验证、已领取的清单操作。
   * @param projectSkills 目标会话的 CLI 返回的技能目录。
   * @param signal 本轮任务取消信号。
   * @param creating 通知小R当前正在创建的技能。
   */
  async prepare(
    sequence: FeatureCall[],
    projectSkills: RemoteSkillCatalog,
    signal: AbortSignal,
    creating?: (name: string) => void,
  ) {
    const required = new Set(
      sequence
        .filter(({ id }) => id === 'project.task')
        .flatMap(({ args }) =>
          typeof args.skill === 'string' ? [args.skill] : [],
        ),
    )
    const proposed = new Map(
      sequence
        .filter(({ id }) => id === 'skill.create')
        .map(({ args }) => [String(args.name), args]),
    )
    const { skills } = await this.library.list()
    const project = new Map(
      projectSkills.skills.map((skill) => [skill.name, skill]),
    )
    const instructions = new Map<string, string>()
    const missing = []

    for (const name of required) {
      signal.throwIfAborted()
      const found = skills.find((skill) => skill.name === name)
      const native = project.get(name)

      if (native && !native.enabled) {
        throw new Error('所需技能已停用：' + name)
      }

      if (native) {
        instructions.set(name, '用 $' + name + ' 加载该项目已启用的技能。')
      } else if (found) {
        instructions.set(name, this.library.read(found.id).body)
      } else if (proposed.has(name)) {
        missing.push(name)
      } else {
        throw new Error('所需技能已不可用：' + name)
      }
    }
    const created = []

    for (const name of missing) {
      signal.throwIfAborted()

      creating?.(name)
      const registered = this.create(proposed.get(name)!)

      instructions.set(name, registered.body)

      created.push(name)
    }

    return { instructions, created }
  }
}
