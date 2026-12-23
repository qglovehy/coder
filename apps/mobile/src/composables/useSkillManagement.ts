import { computed, ref, shallowRef, watch } from 'vue'
import type {
  ManagedSkillDocument,
  ManagedSkillSummary,
} from '@coder/protocol/skillManagement'
import { showDialog } from '@/services/dialog'
import { skillManagementApi, type SkillDraft } from '@/services/skillManagement'

/** 管理设置页技能目录和编辑草稿，屏蔽断开或切换电脑后的旧响应。
 * @param available 设置可见且当前电脑已接通。
 * @param connection 当前电脑的连接标识。
 */
export function useSkillManagement(
  available: () => boolean,
  connection: () => string,
) {
  const skills = shallowRef<ManagedSkillSummary[]>([])
  const query = ref('')
  const loading = ref(false)
  const listError = ref('')
  const warning = ref('')
  const mode = ref<'preview' | 'edit' | 'create' | null>(null)
  const selected = shallowRef<ManagedSkillSummary | null>(null)
  const document = shallowRef<ManagedSkillDocument | null>(null)
  const draft = ref<SkillDraft>({ name: '', description: '', body: '' })
  const dialogError = ref('')
  const reading = ref(false)
  const saving = ref(false)
  const deleting = ref(false)
  let connectionVersion = 0
  let listVersion = 0
  let dialogVersion = 0

  const filtered = computed(() => {
    const keyword = query.value.trim().toLowerCase()

    return skills.value.filter(({ name, description }) =>
      (name + '\n' + description).toLowerCase().includes(keyword),
    )
  })

  /** 读取当前电脑上的技能目录。 */
  async function refresh() {
    if (!available() || loading.value) {
      return
    }

    const version = ++listVersion

    loading.value = true

    listError.value = ''

    try {
      const catalog = await skillManagementApi.list()

      if (version === listVersion) {
        skills.value = catalog.skills

        warning.value = catalog.warning ?? ''
      }
    } catch (cause) {
      if (version === listVersion) {
        listError.value =
          cause instanceof Error ? cause.message : '读取技能失败'
      }
    } finally {
      if (version === listVersion) {
        loading.value = false
      }
    }
  }

  /** 清理弹窗状态并使待读取结果失效。 */
  function close() {
    if (saving.value) {
      return
    }

    dialogVersion++

    mode.value = null

    selected.value = null

    document.value = null

    reading.value = false

    dialogError.value = ''
  }

  /** 加载技能进查看或编辑弹窗。
   * @param skill 用户点击的技能条目。
   * @param next 打开查看或编辑。
   */
  async function open(skill: ManagedSkillSummary, next: 'preview' | 'edit') {
    if (!available() || saving.value) {
      return
    }

    const version = ++dialogVersion

    mode.value = next

    selected.value = skill

    document.value = null

    dialogError.value = ''

    reading.value = true

    try {
      const loaded = await skillManagementApi.read(skill.id)

      if (version === dialogVersion) {
        document.value = loaded

        draft.value = {
          name: loaded.name,
          description: loaded.description,
          body: loaded.body,
        }
      }
    } catch (cause) {
      if (version === dialogVersion) {
        dialogError.value =
          cause instanceof Error ? cause.message : '读取技能失败'
      }
    } finally {
      if (version === dialogVersion) {
        reading.value = false
      }
    }
  }

  /** 开始在共享目录中创建技能。 */
  function create() {
    if (!available() || saving.value) {
      return
    }

    close()

    draft.value = { name: '', description: '', body: '' }

    mode.value = 'create'
  }

  /** 修改后刷新列表，避免旧列表请求继续覆盖更新。 */
  function reload() {
    listVersion++

    loading.value = false

    void refresh()
  }

  /** 提交草稿，失败时保留当前编辑内容。 */
  async function save() {
    if (
      !available() ||
      saving.value ||
      reading.value ||
      !mode.value ||
      mode.value === 'preview'
    ) {
      return
    }

    if (mode.value === 'edit' && !document.value) {
      return
    }

    const { name, description, body } = draft.value

    if (!name.trim() || !description.trim() || !body.trim()) {
      dialogError.value = '请填写技能名称、说明和正文'

      return
    }

    const version = connectionVersion

    saving.value = true

    dialogError.value = ''

    try {
      const saved = await skillManagementApi.save(draft.value, document.value)

      if (version === connectionVersion) {
        skills.value = [
          ...skills.value.filter(({ id }) => id !== saved.id),
          saved,
        ].sort(
          (a, b) =>
            Number(b.editable) - Number(a.editable) ||
            a.name.localeCompare(b.name),
        )

        saving.value = false

        close()

        reload()
      }
    } catch (cause) {
      if (version === connectionVersion) {
        dialogError.value =
          cause instanceof Error ? cause.message : '保存技能失败'
      }
    } finally {
      if (version === connectionVersion) {
        saving.value = false
      }
    }
  }

  /** 确认后删除技能，拒绝操作期间切换电脑后的提交。
   * @param skill 用户要删除的技能。
   */
  async function remove(skill: ManagedSkillSummary) {
    if (!available() || deleting.value) {
      return
    }

    const version = connectionVersion

    deleting.value = true

    listError.value = ''

    try {
      const original = await skillManagementApi.read(skill.id)

      if (version !== connectionVersion) {
        return
      }

      const choice = await showDialog({
        title: '删除技能',
        content: '删除「' + original.name + '」？CLI 将不再发现这个技能。',
        confirmText: '删除',
      })

      if (choice.confirm && version === connectionVersion && available()) {
        await skillManagementApi.remove(original)

        if (version === connectionVersion) {
          skills.value = skills.value.filter(({ id }) => id !== skill.id)

          reload()
        }
      }
    } catch (cause) {
      if (version === connectionVersion) {
        listError.value =
          cause instanceof Error ? cause.message : '删除技能失败'
      }
    } finally {
      if (version === connectionVersion) {
        deleting.value = false
      }
    }
  }

  watch(
    [available, connection],
    () => {
      connectionVersion++

      listVersion++

      loading.value = false

      saving.value = false

      deleting.value = false

      skills.value = []

      listError.value = ''

      warning.value = ''

      query.value = ''

      close()
    },
    { flush: 'sync' },
  )

  return {
    available,
    connection,
    skills,
    filtered,
    query,
    loading,
    listError,
    warning,
    mode,
    selected,
    document,
    draft,
    reading,
    saving,
    deleting,
    dialogError,
    refresh,
    open,
    create,
    close,
    save,
    remove,
  }
}
