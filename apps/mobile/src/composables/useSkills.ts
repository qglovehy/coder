import { ref, watch, type Ref } from 'vue'
import type { RemoteSkill } from '../types/protocol'
import { listSkills } from '../services/skills'

/** 按项目懒加载技能，切换项目后隔离旧请求结果。
 * @param projectId 获取当前项目标识的函数。
 * @param connected 当前电脑连接状态。
 */
export function useSkills(projectId: () => string, connected: Ref<boolean>) {
  const skills = ref<RemoteSkill[]>([])
  const loading = ref(false)
  const error = ref('')
  let loaded = false
  let revision = 0

  /** 使当前技能缓存失效，旧请求不能覆盖新的项目。 */
  function invalidate() {
    revision++

    loaded = false

    loading.value = false

    skills.value = []

    error.value = ''
  }

  /** 加载当前项目的技能，只允许同一项目有一个读取请求。
   * @param forceReload 是否绕过已有缓存重新扫描磁盘。
   */
  async function refresh(forceReload = false) {
    if (
      !connected.value ||
      !projectId() ||
      loading.value ||
      (loaded && !forceReload)
    ) {
      return
    }

    const ticket = revision

    loading.value = true

    error.value = ''

    try {
      const result = await listSkills(projectId(), forceReload)

      if (ticket === revision) {
        skills.value = result.skills

        error.value = result.errors.join('；')

        loaded = true
      }
    } catch (cause) {
      if (ticket === revision) {
        error.value = cause instanceof Error ? cause.message : '技能读取失败'
      }
    } finally {
      if (ticket === revision) {
        loading.value = false
      }
    }
  }

  watch([projectId, connected], invalidate)

  return { skills, loading, error, refresh, invalidate }
}
