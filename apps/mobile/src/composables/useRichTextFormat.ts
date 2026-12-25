import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { KnowledgeModel } from '@coder/protocol/personalKnowledge'
import { knowledgeNoteAttachmentScope } from '@coder/protocol/attachments'
import {
  richTextFormatAction,
  richTextFormatLimit,
  richTextFormatRequirementsLimit,
  richTextImageEditAction,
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
import type { RemoteAttachment } from '@/types/protocol'
import { readAttachmentBase64, uploadAttachment } from '@/services/attachments'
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
  const preview = shallowRef<RichTextFormatPreview>()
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
  let formatContext = ''
  let imageModelId = ''
  let attempt = 0
  let commitImages: (() => void) | undefined

  onBeforeUnmount(() => {
    alive = false
  })

  watch(
    () => preferences.agentContext,
    () => {
      if (formatting.value || preview.value) {
        finish('电脑连接已更换，请重新格式化')
      }
    },
    { flush: 'sync' },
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

    imageModelId = ''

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
    if (formatting.value || loadingModels.value) {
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
    if (formatting.value || !preview.value) {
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

  /** 使用本次格式化选中的模型，分块传输参考图和生成结果。
   * @param modelId 本次格式化使用的模型标识。
   * @param job 经过编辑器校验的图片生成要求。
   * @param active 当前编辑器与该电脑连接是否仍有效。
   */
  async function generateImages(
    modelId: string,
    job: RichTextImageJob,
    active: () => boolean,
  ) {
    const scope = knowledgeNoteAttachmentScope
    const context = preferences.agentContext
    const temporary: string[] = []

    /** 仅在原来那台电脑上清除本次的临时文件。
     * @param id 临时附件编号。
     */
    async function release(id: string) {
      if (
        preferences.agentContext === context &&
        transport.status.value === 'connected'
      ) {
        await transport
          .request('attachment.cancel', { projectId: scope, id })
          .catch(() => {})
      }
    }

    try {
      let referenceId: string | undefined

      if (job.source) {
        const reference = imageStorage()?.lookup(job.source)

        if (!reference) {
          throw new Error('无法读取参考图，请重新加载原图')
        }
        const data = await reference.read()

        if (!active()) {
          throw new Error('格式化已取消')
        }
        const uploaded = await uploadAttachment(
          scope,
          reference,
          data,
          () => !active(),
          () => {},
        )

        referenceId = uploaded.id

        temporary.push(referenceId)
      }

      if (!active()) {
        throw new Error('格式化已取消')
      }
      const output = await transport.request<RemoteAttachment[]>(
        richTextImageEditAction,
        {
          modelId,
          referenceId,
          prompt: job.prompt,
          count: job.count,
        },
      )

      // The agent consumes its temporary copy of the reference before calling the provider.
      if (referenceId) {
        temporary.pop()
      }

      if (!Array.isArray(output) || output.length !== job.count) {
        throw new Error('图片服务未返回完整结果')
      }

      temporary.push(...output.map(({ id }) => id))
      const images: RichTextGeneratedImage[] = []

      for (const file of output) {
        if (
          !active() ||
          file.kind !== 'image' ||
          !['image/png', 'image/jpeg', 'image/webp'].includes(file.mime)
        ) {
          throw new Error('图片服务返回无效结果，或本次格式化已取消')
        }

        images.push({
          name: file.name,
          size: file.size,
          mime: file.mime,
          data: await readAttachmentBase64(scope, file),
        })
      }

      return images
    } finally {
      await Promise.all(temporary.map(release))
    }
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
        const modelId = imageModelId

        if (event.jobs.length && !modelId) {
          throw new Error('请更新电脑代理后再生成图片')
        }

        processingImages.value = true
        const images: Record<number, RichTextGeneratedImage[]> = {}

        for (const job of event.jobs) {
          images[job.index] = await generateImages(modelId, job, active)
        }

        if (active()) {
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
        imageModelId = result?.imageModelId || ''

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
    formatting,
    processingImages,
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
