import { computed, ref, watch } from 'vue'
import { isCodexProvider } from '@coder/protocol/apiConnections'
import {
  usePreferencesStore,
  type StoredModelSettings,
} from '../store/preferences'
import type { RemoteExecution, RemoteModel } from '../types/protocol'
import {
  defaultModelSettings,
  modelSelectionEffort,
  resolveModelSettings,
} from '../services/modelSettings'

/** 按会话管理模型配置；未创建会话时编辑新会话默认值。
 * @param threadId 当前会话标识的响应式读取函数，为空时使用新会话默认值。
 */
export function useModelSettings(threadId: () => string = () => '') {
  const preferences = usePreferencesStore()
  const models = ref<RemoteModel[]>([])
  const selection = ref<StoredModelSettings>({
    modelId: preferences.modelId,
    effort: preferences.effort,
    fast: preferences.fast,
  })
  let restoring = false
  const model = computed({
    get: () => selection.value.modelId,
    set: (modelId: string) => {
      selection.value = { ...selection.value, modelId }
    },
  })
  const effort = computed({
    get: () => selection.value.effort,
    set: (strength: string) => {
      selection.value = { ...selection.value, effort: strength }
    },
  })
  const fast = computed({
    get: () => selection.value.fast,
    set: (enabled: boolean) => {
      selection.value = { ...selection.value, fast: enabled }
    },
  })

  /** 同步保存当前配置，避免切换会话前尚未落盘的选择写入其他会话。 */
  function save() {
    if (restoring) {
      return
    }

    const id = threadId()

    if (id) {
      preferences.setThreadModelSettings(id, selection.value)
    } else {
      preferences.$patch(selection.value)
    }
  }

  watch(selection, save, { flush: 'sync' })

  watch(
    [() => preferences.modelContext, threadId, () => preferences.cliProvider],
    ([agent, id], previous) => {
      restoring = true

      if (
        previous.length &&
        (previous[0] !== agent || previous[2] !== preferences.cliProvider)
      ) {
        models.value = []
      }

      const saved = preferences.threadModelSettings[agent]?.[id]
      const defaults = {
        modelId: preferences.modelId,
        effort: preferences.effort,
        fast: preferences.fast,
      }
      const settings = id && saved ? saved : defaults

      const switchedCodex =
        previous.length &&
        previous[2] !== preferences.cliProvider &&
        isCodexProvider(preferences.cliProvider) &&
        (!settings.effort || settings.effort === 'low')

      apply(
        settings.modelId,
        switchedCodex ? 'high' : settings.effort,
        settings.fast,
      )

      restoring = false

      if (id) {
        save()
      }
    },
    { immediate: true, flush: 'sync' },
  )

  /** 应用选择，关闭所选模型不支持的 Fast。
   * @param id 期望选择的模型标识。
   * @param strength 期望选择的强度。
   * @param enabled 是否启用 Fast。
   */
  function apply(id: string, strength: string, enabled: boolean) {
    const result = models.value.length
      ? resolveModelSettings(models.value, id, strength, enabled)
      : { model: id, effort: strength, fast: enabled }

    if (
      selection.value.modelId === result.model &&
      selection.value.effort === result.effort &&
      selection.value.fast === result.fast
    ) {
      return
    }

    selection.value = {
      modelId: result.model,
      effort: result.effort,
      fast: result.fast,
    }
  }

  /** 使用最新账号目录校验偏好。
   * @param catalog 从电脑代理读取的目录。
   */
  function setModels(catalog: RemoteModel[]) {
    const unchanged =
      models.value.length === catalog.length &&
      catalog.every((model, index) => {
        const previous = models.value[index]

        return (
          previous.id === model.id &&
          previous.name === model.name &&
          previous.isDefault === model.isDefault &&
          previous.defaultEffort === model.defaultEffort &&
          previous.fastServiceTier === model.fastServiceTier &&
          previous.efforts.length === model.efforts.length &&
          previous.efforts.every(
            (effort, offset) => effort === model.efforts[offset],
          )
        )
      })

    if (!unchanged) {
      models.value = catalog
    }

    apply(model.value, effort.value, fast.value)
  }

  /** 切换 GPT 模型默认使用高档位，其他模型保留仍然支持的强度。
   * @param id 用户选中的模型标识。
   */
  function selectModel(id: string) {
    const selected = models.value.find((item) => item.id === id)

    if (selected && id !== model.value) {
      apply(id, modelSelectionEffort(selected) ?? effort.value, fast.value)
    }
  }

  /** 恢复当前 CLI 的真实默认模型与强度，并关闭 Fast。 */
  function resetModelSettings() {
    const defaults = defaultModelSettings(models.value, preferences.cliProvider)

    if (!defaults) {
      return false
    }

    apply(defaults.modelId, defaults.effort, false)

    return true
  }

  /** 更换电脑时清除目录，保留偏好等待新目录校验。 */
  function clearModels() {
    models.value = []
  }

  /** 恢复电脑端保存的会话执行配置，并按最新目录校验能力。
   * @param execution 当前统一会话的执行选择。
   */
  function restoreExecution(execution: RemoteExecution) {
    apply(
      execution.model || model.value,
      execution.effort ?? effort.value,
      execution.fast ?? fast.value,
    )
  }

  return {
    models,
    model,
    effort,
    fast,
    setModels,
    selectModel,
    resetModelSettings,
    clearModels,
    restoreExecution,
  }
}
