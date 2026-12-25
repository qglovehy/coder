import {
  computed,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
  type InjectionKey,
} from 'vue'
import type {
  AssistantModel,
  AssistantProgramTask,
} from '@coder/protocol/assistant'
import type { KnowledgeModel } from '@coder/protocol/personalKnowledge'
import { knowledgeNoteAttachmentScope } from '@coder/protocol/attachments'
import {
  richTextFormatAction,
  richTextFormatLimit,
  richTextModelsAction,
} from '@coder/protocol/richText'
import type {
  RichTextCommand,
  RichTextFormatEvent,
  RichTextFormatPreview,
  RichTextGeneratedImage,
  RichTextImageJob,
  RichTextImageStorage,
} from '@/components/richTextEditor'
import { uploadAttachment } from '@/services/attachments'
import { transport } from '@/services/transport'
import { resolveModelSettings } from '@/services/modelSettings'
import { taskPickerModels } from '@/services/taskModelPicker'
import { usePreferencesStore } from '@/store/preferences'

export const openImageTaskKey: InjectionKey<(session: string) => void> =
  Symbol('open-image-task')

const modelCatalogLifetime = 5 * 60 * 1000
const imageTaskPollInterval = 1200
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
 * @param imageStorage Document-owned original and output image storage.
 * @param updateMarkdown Publish confirmed Markdown after registering any new images.
 */
export function useRichTextFormat(
  preferredModel: () => string | undefined,
  dispatch: (
    action: RichTextCommand['action'],
    value?: RichTextCommand['value'],
  ) => void,
  imageStorage: () => RichTextImageStorage | undefined,
  updateMarkdown: (markdown: string) => void,
) {
  const settingsOpen = ref(false)
  const formatting = ref(false)
  const processingImages = ref(false)
  const taskSession = ref('')
  const imageTarget = computed(() => imageStorage()?.target?.())
  const restoredTask = shallowRef<AssistantProgramTask | null>(null)
  const checkingImageTask = ref(false)
  const busy = computed(
    () => formatting.value || checkingImageTask.value || !!restoredTask.value,
  )
  const preview = shallowRef<RichTextFormatPreview>()
  const error = ref('')
  const preferences = usePreferencesStore()
  const requirements = ref('')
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
  let formatContext = ''
  let formatModel: AssistantModel | undefined
  let attempt = 0
  let commitImages: (() => void) | undefined

  onBeforeUnmount(() => {
    alive = false
  })

  watch(
    () => preferences.agentContext,
    () => {
      requirements.value = ''

      if (formatting.value || preview.value) {
        finish('电脑连接已更换，请重新格式化')
      }
    },
    { flush: 'sync' },
  )

  watch(
    [
      () => imageTarget.value?.kind,
      () => imageTarget.value?.id,
      () => preferences.agentContext,
      transport.status,
      formatting,
    ],
    async ([kind, id, context, status, local], previous, onCleanup) => {
      if (
        kind !== previous[0] || id !== previous[1] || context !== previous[2]
      ) {
        restoredTask.value = null
      }

      checkingImageTask.value = !!kind && !!id && !local && !restoredTask.value

      if (!kind || !id || local || status !== 'connected') {
        return
      }

      let current = true

      onCleanup(() => {
        current = false
      })

      // The target is stored with the task on the agent, so reopening an editor
      // or changing browsers doesn't rely on any state from the old editor.
      while (current) {
        try {
          const task = await transport.request<AssistantProgramTask | null>(
            'assistant.task.read',
            { target: { kind, id } },
          )

          if (!current) {
            return
          }

          restoredTask.value = task

          checkingImageTask.value = false

          if (!task) {
            return
          }
        } catch (cause) {
          if (!current) {
            return
          }

          // Earlier agents only accept an ID and return this error for a target lookup.
          if (
            !restoredTask.value && cause instanceof Error && cause.message === '小R任务不存在'
          ) {
            checkingImageTask.value = false

            return
          }
        }

        await new Promise((resolve) => setTimeout(resolve, imageTaskPollInterval))
      }
    },
    { immediate: true, flush: 'sync' },
  )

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
    attempt++

    error.value = message

    formatting.value = false

    processingImages.value = false

    preview.value = undefined

    commitImages = undefined

    formatModel = undefined

    taskSession.value = ''

    if (message) {
      dispatch('discardFormat')
    }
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
    if (busy.value || loadingModels.value) {
      return
    }

    formatting.value = true

    error.value = ''

    settingsOpen.value = false

    formatContext = preferences.agentContext

    dispatch(
      'formatSource',
      imageStorage() && requirements.value.trim() ? 'images' : undefined,
    )
  }

  /** 取消预览并释放尚未应用的结果。 */
  function discardPreview() {
    dispatch('discardFormat')

    finish('')
  }

  /** 校验最终附件数量，并等待编辑器确认正文没有变化。 */
  function confirmPreview() {
    if (busy.value || !preview.value) {
      return
    }

    try {
      const storage = imageStorage()

      if (!storage) {
        throw new Error('当前编辑器无法保存处理后的图片')
      }

      commitImages = storage.stage(preview.value)

      formatting.value = true

      dispatch('confirmFormat')
    } catch (cause) {
      finish(cause instanceof Error ? cause.message : '无法保存处理后的图片')
    }
  }

  /** Dispatch one background task and show its saved images while this editor is open.
   * @param jobs The image operations authorized by the editor's format plan.
   * @param model The model and agent selected when formatting started.
   * @param active Whether this editor is still following the request.
   */
  async function generateImages(
    jobs: RichTextImageJob[],
    model: AssistantModel,
    active: () => boolean,
  ) {
    const storage = imageStorage()
    const target = storage?.target?.()

    if (!target) {
      throw new Error('请先保存这份笔记或资料，再交给小R生图')
    }
    const scope = knowledgeNoteAttachmentScope
    const context = preferences.agentContext
    const references = new Map<string, string>()
    const requestId =
      globalThis.crypto?.randomUUID?.() ??
      'images-' +
        Date.now().toString(36) +
        '-' +
        Math.random().toString(36).slice(2)
    let task: AssistantProgramTask

    try {
      for (const { source } of jobs) {
        if (!source || references.has(source)) {
          continue
        }
        const reference = storage.lookup(source)

        if (!reference) {
          throw new Error('无法读取参考图，请重新加载原图')
        }
        const data = await reference.read()

        if (!active()) {
          throw new Error('编辑器已关闭')
        }
        const upload = await uploadAttachment(
          scope,
          reference,
          data,
          () => !active(),
          () => {},
        )

        references.set(source, upload.id)
      }

      if (!active()) {
        return
      }

      try {
        task = await transport.request<AssistantProgramTask>(
          'assistant.task.create',
          {
            kind: 'richText.images',
            requestId,
            target,
            model,
            jobs: jobs.map(({ index, count, prompt, source }) => ({
              index,
              count,
              prompt,
              referenceId: source ? references.get(source) : undefined,
            })),
          },
        )
      } catch (cause) {
        const accepted =
          active() &&
          (await transport
            .request<AssistantProgramTask>('assistant.task.read', {
              id: requestId,
            })
            .catch(() => undefined))

        if (!accepted) {
          throw cause
        }

        task = accepted
      }
    } finally {
      if (
        context === preferences.agentContext &&
        transport.status.value === 'connected'
      ) {
        await Promise.all(
          [...references.values()].map((id) =>
            transport
              .request('attachment.cancel', { projectId: scope, id })
              .catch(() => {}),
          ),
        )
      }
    }

    if (!active()) {
      return
    }

    taskSession.value = task.session

    while (task.status === 'running' && active()) {
      await new Promise((resolve) => setTimeout(resolve, imageTaskPollInterval))

      if (!active()) {
        return
      }

      task = await transport.request<AssistantProgramTask>(
        'assistant.task.read',
        { id: task.id },
      )
    }

    if (
      task.status !== 'completed' ||
      task.result?.kind !== 'richText.images'
    ) {
      throw new Error(task.error || '小R生图任务已停止')
    }
    const images: Record<number, RichTextGeneratedImage[]> = {}

    for (const { index, count } of jobs) {
      const saved = task.result.images[index]

      if (!Array.isArray(saved) || saved.length !== count) {
        throw new Error('生图结果未完整保存，请查看小R任务')
      }

      images[index] = []

      for (const file of saved) {
        if (!active()) {
          return
        }
        const { data } = await transport.request<{ data: string }>(
          target.kind === 'note'
            ? 'knowledge.noteImage'
            : 'knowledge.sourceImage',
          { id: target.id, imageId: file.id },
        )

        images[index].push({ ...file, data, savedId: file.id })
      }
    }

    return images
  }

  /** Send the live editor document and apply the validated result in the view.
   * @param event Document snapshot or result of applying the format command.
   */
  async function receive(event: RichTextFormatEvent) {
    if (!formatting.value || !alive) {
      return
    }

    if ('error' in event) {
      if (!event.error && commitImages && preview.value) {
        commitImages()

        updateMarkdown(preview.value.markdown)
      }

      finish(event.error)

      return
    }

    if ('preview' in event) {
      preview.value = event.preview

      formatting.value = false

      processingImages.value = false

      return
    }

    const context = formatContext
    const ticket = attempt
    const active = () =>
      alive &&
      formatting.value &&
      ticket === attempt &&
      context === preferences.agentContext

    try {
      if ('jobs' in event) {
        if (event.jobs.length === 0) {
          dispatch('previewFormat', {})

          return
        }

        if (!formatModel) {
          throw new Error('未找到本次格式化选中的模型')
        }

        processingImages.value = true
        const images = await generateImages(event.jobs, formatModel, active)

        if (active() && images) {
          dispatch('previewFormat', images)
        }

        return
      }

      if (event.source.length > richTextFormatLimit) {
        finish('正文过长，请缩短正文后重试')

        return
      }
      const loaded = await loadModels()

      if (!active()) {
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

      formatModel = {
        id: selected.value.id,
        effort: effort.value,
        agentId: agent.value || undefined,
      }
      const result = await transport.request<{
        html: string
        imageModelId?: string
      }>(richTextFormatAction, {
        html: event.source,
        modelId: selected.value.id,
        effort: effort.value || undefined,
        agentId: agent.value,
        ...(event.imageEditing && { imageEditing: true }),
        ...(requirements.value.trim() && {
          requirements: requirements.value.trim(),
        }),
      })

      if (active()) {
        if (result.imageModelId) {
          formatModel.id = result.imageModelId
        }

        dispatch('applyFormat', result?.html)
      }
    } catch (cause) {
      if (active()) {
        finish(cause instanceof Error ? cause.message : 'AI 格式化失败，请重试')
      }
    }
  }

  return {
    settingsOpen,
    loadingModels,
    formatting: busy,
    processingImages: computed(
      () => processingImages.value || !!restoredTask.value,
    ),
    taskSession: computed(
      () => restoredTask.value?.session ?? taskSession.value,
    ),
    checkingImageTask,
    preview,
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
    confirmPreview,
    discardPreview,
  }
}
