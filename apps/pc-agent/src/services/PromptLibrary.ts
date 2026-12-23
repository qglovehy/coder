import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { privateConfigDirectory } from '../../../../config/local.mjs'
import {
  fullStackPromptDescription,
  fullStackPromptId,
  promptCategoryDescriptionLimit,
  promptCategoryNameLimit,
  promptNameKey,
  type PromptCategories,
  type PromptLibrarySnapshot,
} from '@coder/protocol/promptLibrary'
import {
  DEFAULT_CUSTOM_INSTRUCTIONS,
  upgradeFullStackPrompt,
} from '@coder/protocol/fullStackPrompt'
import { agentInstructionsLimit } from '@coder/protocol/settings'
import { saveWorkspaceFile } from './WorkspaceHistory'

export type TaskAgentReader = (id: unknown) => string | undefined

/** Apply selected agent preferences inside a task's existing rules.
 * @param task Task-specific evidence and output requirements.
 * @param agent Snapshot of the selected agent's instructions.
 */
export function withTaskAgent(task: string, agent?: string) {
  return agent
    ? task +
        '\n\n以下是用户选择的智能体偏好，仅在符合上述任务规则时使用。保留上述输出格式和资料处理要求。\n' +
        agent
    : task
}

/** Validate complete libraries before atomically publishing them to all clients.
 * @param input Untrusted shared settings or stored library.
 */
function validateLibrary(input: unknown): PromptCategories {
  const library = input as Partial<PromptCategories> | null
  const ids = new Set<string>()
  const names = new Set<string>()

  if (
    !library ||
    !Array.isArray(library.categories) ||
    typeof library.activeId !== 'string'
  ) {
    throw new Error('智能体配置格式无效')
  }

  for (const entry of library.categories) {
    if (
      typeof entry?.id !== 'string' ||
      (entry.id !== fullStackPromptId &&
        !new RegExp('^prompt-[a-z\\d-]{1,48}$').test(entry.id)) ||
      ids.has(entry.id) ||
      typeof entry.name !== 'string' ||
      !entry.name.trim() ||
      entry.name.length > promptCategoryNameLimit ||
      names.has(promptNameKey(entry.name.trim())) ||
      (entry.description !== undefined &&
        (typeof entry.description !== 'string' ||
          entry.description.length > promptCategoryDescriptionLimit)) ||
      typeof entry.instructions !== 'string' ||
      entry.instructions.length > agentInstructionsLimit
    ) {
      throw new Error('智能体名称、描述或提示词无效，请检查重复名称和内容长度')
    }

    ids.add(entry.id)

    names.add(promptNameKey(entry.name.trim()))
  }

  if (
    !ids.has(fullStackPromptId) ||
    !ids.has(library.activeId) ||
    library.categories.some(
      (row) =>
        row.autoCreated &&
        (row.id === fullStackPromptId || row.id === library.activeId),
    )
  ) {
    throw new Error('默认智能体不存在')
  }

  return {
    activeId: library.activeId,
    categories: library.categories.map(
      ({ id, name, instructions, autoCreated, description }) => ({
        id,
        ...(autoCreated === true && { autoCreated: true as const }),
        name: name.trim(),
        ...(description !== undefined && { description: description.trim() }),
        instructions:
          id === fullStackPromptId
            ? upgradeFullStackPrompt(instructions)
            : instructions,
      }),
    ),
  }
}

/** Store the prompt library for the current computer across restarts. */
export class PromptLibrary {
  /** Resolve the private file without modifying it.
   * @param file Private storage path, replaceable in tests.
   */
  constructor(
    private file = join(privateConfigDirectory(), 'prompt-library.json'),
  ) {}

  /** Read the current version, exposing a missing file as an uninitialized library. */
  read(): PromptLibrarySnapshot {
    try {
      const stored = JSON.parse(
        readFileSync(this.file, 'utf8'),
      ) as PromptLibrarySnapshot

      if (!Number.isSafeInteger(stored.revision) || stored.revision < 1) {
        throw new Error('智能体配置版本无效')
      }

      return {
        revision: stored.revision,
        library: validateLibrary(stored.library),
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { revision: 0, library: null }
      }

      throw new Error('无法读取电脑端智能体配置', { cause: error })
    }
  }

  /** 读取指定智能体的指令，空字符串代表当前的共享默认项。
   * @param id 智能体 ID，旧客户端也可省略。
   * @param options 控制已移除的智能体是否回退至当前默认项。
   */
  taskInstructions(id: unknown, options: { fallbackToDefault?: boolean } = {}) {
    const { fallbackToDefault = false } = options

    if (id === undefined) {
      return
    }

    if (typeof id !== 'string' || id.length > 64) {
      throw new Error('智能体选择无效')
    }
    const { library } = this.read()
    const defaultId = library?.activeId || fullStackPromptId
    const selected = id || defaultId
    const agent = library?.categories.find((entry) => entry.id === selected)

    if (!agent && fallbackToDefault) {
      return library?.categories.find((entry) => entry.id === defaultId)
        ?.instructions
    }

    if (!agent && (library || selected !== fullStackPromptId)) {
      throw new Error('所选智能体已不可用，请重新选择')
    }

    return agent?.instructions
  }

  /** Save only if no other client changed the library since the caller read it.
   * @param input Candidate library and expected version.
   */
  save(input: unknown): PromptLibrarySnapshot {
    const value = input as { revision?: unknown; library?: unknown } | null
    const current = this.read()

    if (value?.revision !== current.revision) {
      return { ...current, conflict: true }
    }
    const library = validateLibrary(value.library)

    // 旧客户端保存时也保留电脑端的来源标记，禁止自行伪造或切换默认。
    for (const row of library.categories) {
      const previous = current.library?.categories.find(
        ({ id }) => id === row.id,
      )

      if (
        row.description === undefined &&
        previous?.description !== undefined
      ) {
        row.description = previous.description
      }

      if (previous?.autoCreated) {
        row.autoCreated = true
      } else {
        delete row.autoCreated
      }
    }

    return this.commit(current.revision, validateLibrary(library))
  }

  /** 未初始化时提供与设置页相同的内置默认项，不主动写盘。 */
  agents() {
    const { revision, library } = this.read()

    return {
      revision,
      library:
        library ??
        ({
          activeId: fullStackPromptId,
          categories: [
            {
              id: fullStackPromptId,
              name: 'AI全栈',
              description: fullStackPromptDescription,
              instructions: DEFAULT_CUSTOM_INSTRUCTIONS,
            },
          ],
        } as PromptCategories),
    }
  }

  /** 统一保存已确认的新智能体，同名永不覆盖。
   * @param revision 确认卡对应的库版本。
   * @param additions 通过功能清单检查的名称、描述和通用提示词。
   */
  createAgents(
    revision: number,
    additions: { name: string; instructions: string; description?: string }[],
  ) {
    const current = this.agents()

    if (current.revision !== revision) {
      throw new Error('智能体库已变化，请重新发起')
    }

    if (!additions.length) {
      throw new Error('缺少智能体')
    }

    for (const { name, instructions, description = '' } of additions) {
      if (!instructions.trim()) {
        throw new Error('缺少智能体提示词')
      }

      current.library.categories.push({
        id: 'prompt-' + randomUUID(),
        name,
        description,
        instructions,
        autoCreated: true,
      })
    }

    return this.commit(revision, validateLibrary(current.library))
  }

  /** 校验智能体库大小并保存下一版本。
   * @param revision 修改前的版本号。
   * @param library 准备保存的智能体库。
   */
  private commit(revision: number, library: PromptCategories) {
    const result = { revision: revision + 1, library }

    if (Buffer.byteLength(JSON.stringify(result)) >= 250 * 1024) {
      throw new Error('智能体库过大，请先清理不再使用的智能体')
    }

    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })

    saveWorkspaceFile(this.file, result)

    return result
  }
}
