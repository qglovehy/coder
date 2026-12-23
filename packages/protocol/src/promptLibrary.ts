export const fullStackPromptId = 'ai-full-stack'
export const fullStackPromptDescription =
  '负责前后端开发和接口联调，排查并修复问题，编写测试，验证功能是否符合需求。'
export const promptCategoryNameLimit = 40
export const promptCategoryDescriptionLimit = 500

export interface PromptCategory {
  id: string
  name: string
  instructions: string
  description?: string
  autoCreated?: true
}

export interface PromptCategories {
  activeId: string
  categories: PromptCategory[]
}

export interface PromptLibrarySnapshot {
  revision: number
  library: PromptCategories | null
  conflict?: true
}

/** 比较分类名时忽略大小写与全半角差异。
 * @param name 已去除首尾空白的分类名。
 */
export function promptNameKey(name: string) {
  return name.normalize('NFKC').toLowerCase()
}
