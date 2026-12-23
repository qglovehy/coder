import { ref } from 'vue'
import type { RemoteProject } from '../types/protocol'
import type { useProjectStore } from '../store/project'
import {
  renameProject,
  reorderProjects,
  removeProject,
  confirmProjectRemoval,
} from '../services/project'
import { message } from '../services/message'
import { usePreferencesStore } from '../store/preferences'

/** 管理项目改名、排序与移除，将服务请求与菜单视图分离。
 * @param projects 当前项目分组 Store。
 * @param options 操作禁用条件及移除成功后的本地状态更新。
 */
export function useProjectManagement(
  projects: ReturnType<typeof useProjectStore>,
  options: { disabled: () => boolean; removed: (projectId: string) => void },
) {
  const preferences = usePreferencesStore()
  const selected = ref<RemoteProject | null>(null)
  const saving = ref(false)
  const reordering = ref(false)
  const removing = ref(false)
  const error = ref('')

  /** 展示项目改名对话框。
   * @param project 要改名的电脑项目。
   */
  function open(project: RemoteProject) {
    if (saving.value || removing.value) {
      return
    }

    error.value = ''

    selected.value = project
  }

  /** 保存展示名称，目录与会话标识保持稳定。
   * @param name 用户填写的新名称。
   */
  async function save(name: string) {
    const project = selected.value

    if (!project || saving.value || removing.value) {
      return
    }

    saving.value = true

    error.value = ''

    try {
      const result = await renameProject(project.id, name)

      projects.add(result)

      selected.value = null

      message.success('项目名称已更新')
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '项目改名失败'
    } finally {
      saving.value = false
    }
  }

  /** 提交一次拖动或上下移动产生的新顺序，确认后再更新列表。
   * @param source 要移动的项目标识。
   * @param target 目标位置的项目标识。
   */
  async function move(source: string, target: string) {
    if (reordering.value || removing.value || source === target) {
      return
    }
    const ids = projects.projectGroups.map((group) => group.id)
    const from = ids.indexOf(source)
    const to = ids.indexOf(target)

    if (from < 0 || to < 0) {
      return
    }

    ids.splice(from, 1)

    ids.splice(to, 0, source)

    reordering.value = true

    try {
      projects.applyMetadata(await reorderProjects(ids))

      projects.error = ''

      message.success('项目顺序已更新')
    } catch (cause) {
      projects.error = cause instanceof Error ? cause.message : '项目排序失败'
    } finally {
      reordering.value = false
    }
  }

  /** 确认后移除项目列表项，保留实际目录和历史会话，失败时保留原列表。
   * @param project 用户在侧栏中选择的项目。
   */
  async function remove(project: RemoteProject) {
    if (
      removing.value ||
      saving.value ||
      reordering.value ||
      options.disabled()
    ) {
      return
    }
    const agentUrl = preferences.agentContext
    const agentToken = preferences.agentToken

    removing.value = true

    error.value = ''

    try {
      const confirmed = await confirmProjectRemoval(project)

      if (
        !confirmed ||
        options.disabled() ||
        preferences.agentContext !== agentUrl ||
        preferences.agentToken !== agentToken
      ) {
        return
      }
      const remaining = await removeProject(project.id)

      if (
        preferences.agentContext !== agentUrl ||
        preferences.agentToken !== agentToken
      ) {
        return
      }

      options.removed(project.id)

      projects.applyMetadata(remaining)

      message.success('项目已移除')
    } catch (cause) {
      if (
        preferences.agentContext === agentUrl &&
        preferences.agentToken === agentToken
      ) {
        error.value = cause instanceof Error ? cause.message : '项目移除失败'
      }
    } finally {
      removing.value = false
    }
  }

  return {
    selected,
    saving,
    reordering,
    removing,
    error,
    open,
    save,
    move,
    remove,
  }
}
