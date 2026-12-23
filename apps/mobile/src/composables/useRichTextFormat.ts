import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { KnowledgeModel } from '@coder/protocol/personalKnowledge'
import {
  richTextFormatAction,
  richTextFormatLimit,
  richTextFormatRequirementsLimit,
  richTextModelsAction,
} from '@coder/protocol/richText'
import type { RichTextFormatEvent } from '@/components/richTextEditor'
import { transport } from '@/services/transport'
import { resolveModelSettings } from '@/services/modelSettings'
import { taskPickerModels } from '@/services/taskModelPicker'
import { usePreferencesStore } from '@/store/preferences'

const modelCatalogLifetime = 5 * 60 * 1000
const models = shallowRef<KnowledgeModel[]>([])
const pendingModels = shallowRef<Promise<boolean>>()
const loadingModels = computed(() => !!pendingModels.value)
let modelsExpireAt = 0

/** 清空目录并使失效连接或配置下发出的请求无法覆盖新结果。 */
function invalidateModels() {
  pendingModels.value = undefined

  modelsExpireAt = 0

  models.value = []
}

watch(
  transport.status,
  (status, previous) => {
    if (previous === 'connected' && status !== 'connected') {
      invalidateModels()
    }
  },
  { flush: 'sync' },
)

transport.subscribe(({ action }) => {
  if (
    action === 'api.connections.changed' ||
    action === 'cli.catalogChanged' ||
    action === 'auth.changed'
  ) {
    invalidateModels()
  }
})

/** 按需读取当前电脑的模型目录，供所有富文本编辑器共享。 */
function loadModels() {
  if (pendingModels.value) {
    return pendingModels.value
  }

  if (Date.now() < modelsExpireAt) {
    return Promise.resolve(true)
  }

  const request = transport
    .request<KnowledgeModel[]>(richTextModelsAction)
    .then((catalog) => {
      if (pendingModels.value !== request) {
        return false
      }

      if (!Array.isArray(catalog)) {
        throw new Error('模型目录格式无效')
      }

      models.value = catalog

      modelsExpireAt = Date.now() + modelCatalogLifetime

      return true
    })
    .catch((cause: unknown) => {
      if (pendingModels.value !== request) {
        return false
      }

      throw cause
    })
    .finally(() => {
      if (pendingModels.value === request) {
        pendingModels.value = undefined
      }
    })

  pendingModels.value = request

  return request
}

/** Manage formatting and model selection for a mounted editor.
 * @param preferredModel Default model from the embedding view, when configured.
 * @param dispatch Send a command to the Tiptap surface.
 */
export function useRichTextFormat(
  preferredModel: () => string | undefined,
  dispatch: (action: 'formatSource' | 'applyFormat', value?: string) => void,
) {
  const settingsOpen = ref(false)
  const formatting = ref(false)
  const error = ref('')
  const preferences = usePreferencesStore()
  const requirements = computed({
    get: () => preferences.richTextFormat.requirements,
    set: (value: string) => {
      preferences.richTextFormat.requirements = value.slice(
        0,
        richTextFormatRequirementsLimit,
      )
    },
  })
  const selected = computed(() => {
    if (preferences.richTextFormat.modelId) {
      return models.value.find(
        ({ id }) => id === preferences.richTextFormat.modelId,
      )
    }

    return (
      models.value.find(({ id }) => id === preferredModel()) ?? models.value[0]
    )
  })
  const effort = computed(
    () =>
      resolveModelSettings(
        taskPickerModels(models.value),
        selected.value?.id ?? '',
        selected.value?.id === preferences.richTextFormat.modelId
          ? preferences.richTextFormat.effort
          : '',
        false,
      ).effort,
  )
  const agent = computed({
    get: () => preferences.richTextFormat.agentId ?? '',
    set: (id: string) => {
      preferences.richTextFormat.agentId = id
    },
  })
  let alive = true

  onBeforeUnmount(() => {
    alive = false
  })

  /** Update the model and reset the previous model's effort selection.
   * @param id Selected text model identifier.
   */
  function selectModel(id: string) {
    preferences.richTextFormat.modelId = id

    preferences.richTextFormat.effort = ''
  }

  /** Remember the selected reasoning effort and the model it belongs to.
   * @param value Selected effort supported by the active model.
   */
  function selectEffort(value: string) {
    if (selected.value?.efforts?.includes(value)) {
      preferences.richTextFormat.modelId = selected.value.id

      preferences.richTextFormat.effort = value
    }
  }

  /** Restore the action and expose the failure beside the toolbar.
   * @param message Optional reason the document could not be formatted.
   */
  function finish(message: string) {
    error.value = message

    formatting.value = false
  }

  /** 读取可用文本模型并保留上次选择。 */
  async function refreshModels() {
    error.value = ''

    try {
      await loadModels()
    } catch {
      if (alive) {
        error.value = '无法读取文本模型，请检查连接后重试'
      }
    }
  }

  /** 展开设置时读取可用的模型目录。 */
  function toggleSettings() {
    settingsOpen.value = !settingsOpen.value

    if (settingsOpen.value) {
      void refreshModels()
    }
  }

  /** Capture the current document at the start of one formatting attempt. */
  function start() {
    if (formatting.value || loadingModels.value) {
      return
    }

    formatting.value = true

    error.value = ''

    settingsOpen.value = false

    dispatch('formatSource')
  }

  /** Send the live editor document and apply the validated result in the view.
   * @param event Document snapshot or result of applying the format command.
   */
  async function receive(event: RichTextFormatEvent) {
    if (!formatting.value || !alive) {
      return
    }

    if ('error' in event) {
      finish(event.error)

      return
    }

    if (event.source.length > richTextFormatLimit) {
      finish('正文过长，请缩短正文后重试')

      return
    }

    try {
      const loaded = await loadModels()

      if (!alive) {
        return
      }

      if (!loaded) {
        finish('模型目录已变更，请重试格式化')

        return
      }

      if (!selected.value) {
        settingsOpen.value = true

        finish(
          models.value.length
            ? '所选模型不可用，请重新选择'
            : '请先配置可用的文本模型',
        )

        return
      }

      const result = await transport.request<{ html: string }>(
        richTextFormatAction,
        {
          html: event.source,
          modelId: selected.value.id,
          effort: effort.value || undefined,
          agentId: agent.value,
          ...(requirements.value.trim() && {
            requirements: requirements.value.trim(),
          }),
        },
      )

      if (alive) {
        dispatch('applyFormat', result?.html)
      }
    } catch (cause) {
      if (alive) {
        finish(cause instanceof Error ? cause.message : 'AI 格式化失败，请重试')
      }
    }
  }

  return {
    settingsOpen,
    loadingModels,
    formatting,
    error,
    selected,
    models,
    agent,
    modelId: computed(
      () => selected.value?.id || preferences.richTextFormat.modelId,
    ),
    effort,
    requirements,
    selectEffort,
    selectModel,
    toggleSettings,
    refreshModels,
    start,
    receive,
  }
}
