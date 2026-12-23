import type {
  ManagedSkillCatalog,
  ManagedSkillDocument,
} from '@coder/protocol/skillManagement'
import { transport } from './transport'

export const skillSources: Record<string, string> = {
  shared: 'CodeR 共享',
  desktop: '桌面 Codex',
  external: '系统或插件',
}
export interface SkillDraft {
  name: string
  description: string
  body: string
}

export const skillManagementApi = {
  /** 读取当前电脑的技能目录。 */
  list() {
    return transport.request<ManagedSkillCatalog>('settings.skills')
  },
  /** 读取指定技能的完整 Markdown。
   * @param id 列表中的技能标识。
   */
  read(id: string) {
    return transport.request<ManagedSkillDocument>('settings.skillRead', { id })
  },
  /** 保存当前草稿。
   * @param draft 用户输入的名称、说明和正文。
   * @param original 编辑前的技能版本，新建时为空。
   */
  save(draft: SkillDraft, original: ManagedSkillDocument | null) {
    return transport.request<ManagedSkillDocument>('settings.skillSave', {
      ...draft,
      ...(original && { id: original.id, revision: original.revision }),
    })
  },
  /** 删除确认时的技能版本。
   * @param original 删除确认前读取的文件。
   */
  remove(original: ManagedSkillDocument) {
    return transport.request<{ deleted: boolean }>('settings.skillDelete', {
      id: original.id,
      revision: original.revision,
    })
  },
}
