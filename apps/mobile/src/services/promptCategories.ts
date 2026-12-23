import { normalizeCustomInstructions } from './defaultInstructions'
import { agentInstructionsLimit } from '@coder/protocol/settings'
import {
  fullStackPromptDescription,
  fullStackPromptId,
  promptCategoryDescriptionLimit,
  promptCategoryNameLimit,
  promptNameKey,
  type PromptCategory,
  type PromptCategories,
} from '@coder/protocol/promptLibrary'
export {
  fullStackPromptId,
  promptCategoryDescriptionLimit,
  promptCategoryNameLimit,
  promptNameKey,
  type PromptCategory,
  type PromptCategories,
}

/** 归一化本地分类，兼容只保存通用提示词的旧偏好。
 * @param value 从本地偏好或设置草稿读取的分类。
 * @param currentInstructions 已保存的活动提示词，旧版也使用这个字段。
 */
export function normalizePromptCategories(
  value: unknown,
  currentInstructions?: unknown,
): PromptCategories {
  const stored = value as Partial<PromptCategories> | null | undefined
  const rows = Array.isArray(stored?.categories) ? stored.categories : []
  const storedFullStack = rows.find((entry) => entry?.id === fullStackPromptId)
  const descriptionFor = (entry?: PromptCategory, defaultDescription = '') =>
    typeof entry?.description === 'string'
      ? entry.description.trim().slice(0, promptCategoryDescriptionLimit)
      : defaultDescription
  const fullStack: PromptCategory = {
    id: fullStackPromptId,
    name: 'AI全栈',
    instructions: normalizeCustomInstructions(storedFullStack?.instructions),
    description: descriptionFor(storedFullStack, fullStackPromptDescription),
  }
  const categories = [fullStack]
  const ids = new Set([fullStack.id])
  const names = new Set([promptNameKey(fullStack.name)])

  for (const entry of rows) {
    if (
      typeof entry?.id !== 'string' ||
      !new RegExp('^prompt-[a-z\\d-]{1,48}$').test(entry.id) ||
      ids.has(entry.id) ||
      typeof entry.name !== 'string' ||
      typeof entry.instructions !== 'string'
    ) {
      continue
    }
    const name = entry.name.trim().slice(0, promptCategoryNameLimit)
    const key = promptNameKey(name)

    if (!name || names.has(key)) {
      continue
    }

    ids.add(entry.id)

    names.add(key)

    categories.push({
      id: entry.id,
      name,
      description: descriptionFor(entry),
      ...(entry.autoCreated === true && { autoCreated: true as const }),
      instructions: entry.instructions.trim().slice(0, agentInstructionsLimit),
    })
  }
  const selected = categories.find(
    ({ id, autoCreated }) => !autoCreated && id === stored?.activeId,
  )

  if (typeof currentInstructions === 'string') {
    if (selected && selected.id !== fullStackPromptId) {
      selected.instructions = currentInstructions
        .trim()
        .slice(0, agentInstructionsLimit)
    } else if (selected || !stored?.activeId) {
      fullStack.instructions = normalizeCustomInstructions(currentInstructions)
    }
  }

  return { activeId: selected?.id ?? fullStackPromptId, categories }
}

/** 返回默认分类内容，供已有的新建、恢复和发送请求使用。
 * @param library 当次保存或恢复的分类。
 */
export function activePromptInstructions(library: PromptCategories) {
  return (
    library.categories.find(({ id }) => id === library.activeId)
      ?.instructions ?? normalizeCustomInstructions(undefined)
  )
}
