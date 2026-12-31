<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
} from 'vue'
import AppCheckboxMark from '@/components/AppCheckboxMark.vue'
import AppDateTimePicker from '@/components/AppDateTimePicker.vue'
import AppEmptyState from '@/components/AppEmptyState.vue'
import AppIcon from '@/components/AppIcon.vue'
import AppInput from '@/components/AppInput.vue'
import AppPagination from '@/components/AppPagination.vue'
import AppRichTextEditor from '@/components/AppRichTextEditor.vue'
import AppScrollView from '@/components/AppScrollView.vue'
import AppLoadingState from '@/components/AppLoadingState.vue'
import AppProgress from '@/components/AppProgress.vue'
import AppSegmentedControl from '@/components/AppSegmentedControl.vue'
import AppSelect from '@/components/AppSelect.vue'
import AppSwitch from '@/components/AppSwitch.vue'
import RichTextPreview from '@/components/RichTextPreview.vue'
import { knowledgeNoteAttachmentScope } from '@coder/protocol/attachments'
import { showDialog } from '@/services/dialog'
import { selectNativeDirectory } from '@/services/project'
import { transport } from '@/services/transport'
import { message } from '@/services/message'
import type { KnowledgeEmbeddingState } from '@coder/protocol/knowledgeEmbedding'
import {
  downloadKnowledgeBackup,
  openKnowledgeFile,
  restoreKnowledgeFile,
  saveKnowledgeFile,
} from '@/services/knowledgeFiles'
import { pickAttachments } from '@/services/attachmentPicker'
import { usePreferencesStore } from '@/store/preferences'
import {
  openMessageResource,
  openWebBrowser,
  resourceLink,
} from '@/services/resourceLinks'
import { exportUtf8 } from '@/services/exportArchive'
import { saveExportFile } from '@/services/saveExportFile'
import TaskModelPicker from '@/components/TaskModelPicker.vue'
import { resolveModelSettings } from '@/services/modelSettings'
import { taskPickerModels } from '@/services/taskModelPicker'
import {
  isKnowledgeEntryCategory,
  isKnowledgeProfileCategory,
  canAnalyzeKnowledgeSource,
  hasMultipleProfileSources,
  defaultKnowledgeSettings,
  knowledgeEntryCategories,
  knowledgeSourceCategory,
  knowledgePersonaCategory,
  knowledgeManualAnalysisLimit,
  knowledgeImportWarningBytes,
  type KnowledgeBackupExport,
  type KnowledgeChatFolderAnalysis,
  type KnowledgeEntryCategory,
  type KnowledgeSearchPage,
  type KnowledgeSettings,
  type KnowledgeCitation,
  type KnowledgeOriginalFile,
  type KnowledgeNoteImage,
  type KnowledgeSnapshot,
  type KnowledgeSource,
} from '@coder/protocol/personalKnowledge'
import {
  knowledgeCaptureDate,
  type KnowledgeCapture,
  sourceTypeOptions,
} from './knowledgeCapture'
import { sourceAvailability } from './sourceAvailability'
import KnowledgeImport from './KnowledgeImport.vue'
import KnowledgeCreateDialog from './KnowledgeCreateDialog.vue'
import KnowledgeChatFolderDialog from './KnowledgeChatFolderDialog.vue'
import KnowledgePreview from './KnowledgePreview.vue'
import {
  isKnowledgeMarkdown,
  knowledgeChapters,
  type KnowledgeChapterDirection,
  type KnowledgePreviewEntry,
  type KnowledgeNoteDraft,
  type KnowledgeNoteSaveResult,
  type KnowledgeSourceSaveOptions,
} from './knowledgePreview'
import KnowledgeDocumentRows from './KnowledgeDocumentRows.vue'
import KnowledgeFindings from './KnowledgeFindings.vue'
import KnowledgeQuestionnaire from './KnowledgeQuestionnaire.vue'
import KnowledgePageLayout from './KnowledgePageLayout.vue'
import KnowledgeProfileRadar from './KnowledgeProfileRadar.vue'
import KnowledgeAnalysisProgress from './KnowledgeAnalysisProgress.vue'
import KnowledgeProfileChat from './KnowledgeProfileChat.vue'
import KnowledgeSourceRows from './KnowledgeSourceRows.vue'
import { knowledgePages, type KnowledgePage } from './navigation'
import { usePersonalKnowledge } from './usePersonalKnowledge'
import {
  analysisSourceLabel,
  useKnowledgeAnalysis,
} from './useKnowledgeAnalysis'
import { useKnowledgePagination } from './useKnowledgePagination'
import './knowledge.scss'

const props = defineProps<{
  page: KnowledgePage
  connected: boolean
  storageMigrationAvailable?: boolean
  modelSettingsOpen?: boolean
  conversationCitation?: KnowledgeCitation
}>()
const emit = defineEmits<{
  navigate: [page: KnowledgePage]
  models: []
  storage: []
}>()
const preferences = usePreferencesStore()
const workspace = usePersonalKnowledge(
  () => props.connected,
  () => preferences.agentContext,
  () => props.page !== 'settings',
)

// 首次进入或重新连接电脑时检查模型；离开页面后忽略尚未返回的结果。
watch(
  () => props.connected,
  async (connected, _previous, onCleanup) => {
    let current = true

    onCleanup(() => {
      current = false
    })

    if (!connected) {
      return
    }

    try {
      const state = await transport.request<KnowledgeEmbeddingState>(
        'knowledge.embeddingStatus',
      )

      if (current && !state.active) {
        message.warning('请先下载向量检索模型')
      }
    } catch (cause) {
      if (current) {
        message.error(
          cause instanceof Error ? cause.message : '无法读取向量检索模型状态',
        )
      }
    }
  },
  { immediate: true },
)

const {
  snapshot,
  searchOptimization,
  optimizationProgressUnavailable,
  setSearchOptimization,
  busy,
  error,
  refresh,
  perform,
  sourceList,
  models,
  modelCatalog,
  modelsLoading,
  refreshModels,
} = workspace
const importForm = ref<InstanceType<typeof KnowledgeImport>>()
const profileChat = ref<InstanceType<typeof KnowledgeProfileChat>>()
const pageScroll = ref<InstanceType<typeof AppScrollView>>()
const sourceListScroll = ref<InstanceType<typeof AppScrollView>>()
const noteListScroll = ref<InstanceType<typeof AppScrollView>>()
const listScrollTarget = ref('')
const importOpen = ref(false)
const importProgress = ref<number>()
const exporting = ref(false)
const exportProgress = ref<number>()
const restoreProgress = ref<number>()
const backupStatus = computed(() => {
  if (restoreProgress.value !== undefined) {
    return restoreProgress.value < 100
      ? '上传 ' + restoreProgress.value + '%'
      : '正在还原…'
  }

  if (exportProgress.value !== undefined) {
    return '下载 ' + exportProgress.value + '%'
  }

  return exporting.value ? '正在导出…' : ''
})
const questionnaireOpen = ref(false)
const step = ref('import')
const steps = [
  { value: 'import', label: '收录素材' },
  { value: 'analyze', label: '分析' },
  { value: 'generate', label: '画像结果' },
]
const analysisNotice = 'AI 分析仅供参考。请核对资料依据，并结合自身情况做决定。'
const query = ref('')
const homeQuery = ref('')
const sourceFilter = ref('')
const projectFilter = 'project'
const categories = computed(() =>
  sourceTypeOptions(snapshot.value?.growthRecords, snapshot.value?.personaCore),
)
const importCategory = computed(
  () =>
    categories.value.find(({ value }) => value === sourceFilter.value)?.value,
)
const sourceFilters = computed(() => [
  { value: '', label: '全部类别' },
  { value: projectFilter, label: '项目' },
  ...categories.value,
])
const results = ref<KnowledgeSource[]>()
const preview = ref<KnowledgePreviewEntry>()
type PreviewRead = {
  entry: KnowledgePreviewEntry
  read: () => Promise<KnowledgePreviewEntry>
  error?: string
}
const previewRead = shallowRef<PreviewRead>()
const switchingPreview = computed(() =>
  Boolean(preview.value && previewRead.value && !previewRead.value.error),
)
const visiblePreview = computed(() => preview.value ?? previewRead.value?.entry)
const browseFullList = ref(false)
const createdNote = shallowRef<{ entry: KnowledgePreviewEntry; id: string }>()
const settings = ref<KnowledgeSettings>({ ...defaultKnowledgeSettings })
const knowledgeTaskModels = computed(() => taskPickerModels(modelCatalog.value))
const indexTermsModel = computed(
  () => snapshot.value?.settings.indexTermsModelId ?? '',
)
const canOptimizeSearch = computed(
  () =>
    props.connected &&
    !busy.value &&
    snapshot.value?.searchOptimizationSupported === true &&
    Boolean(indexTermsModel.value) &&
    searchOptimization.value?.status !== 'running',
)
const optimizingSearch = computed(
  () =>
    searchOptimization.value?.status === 'running' &&
    searchOptimization.value.operation !== 'restore',
)
const pendingSearchOptimization = computed(() => {
  const job = searchOptimization.value

  if (job?.operation === 'restore' || job?.total === undefined) {
    return 0
  }

  return Math.max(0, job.total - (job.checked ?? job.processed + (job.failed ?? 0)))
})
const optimizationResult = computed(() => {
  const job = searchOptimization.value
  const restoring = job?.operation === 'restore'

  if (job?.status === 'failed') {
    if (restoring) {
      return job.failed
        ? `已恢复 ${job.processed} 份资料，${job.failed} 份失败。可以再次恢复。`
        : '恢复已中断。请检查向量检索模型后重试。'
    }

    return job.failed
      ? `已优化 ${job.processed} 份资料，${job.failed} 份失败。可以重试未完成的资料。`
      : '优化已中断。请检查向量检索模型和搜索优化模型后重试。'
  }

  if (job?.status === 'cancelled' && !restoring) {
    const saved =
      job.total === undefined ? '已优化的资料' : `已优化的 ${job.processed} 份资料`
    const failed = job.failed ? `本次有 ${job.failed} 份优化失败。` : ''

    return `已停止优化。${saved}会保留。${failed}下次继续处理未完成的资料。`
  }

  if (job?.status !== 'completed') {
    return ''
  }

  if (job.total === 0) {
    return restoring
      ? '当前已使用原始分段和关键词。'
      : '当前资料已完成搜索优化。'
  }

  return restoring
    ? `已恢复 ${job.processed} 份资料。`
    : `已优化 ${job.processed} 份资料。`
})
let notifyOptimizationCompletion = false

watch(searchOptimization, (job, previous) => {
  if (
    job?.status === 'completed' &&
    (notifyOptimizationCompletion || previous?.status === 'running')
  ) {
    void showDialog({
      title:
        job.operation === 'restore'
          ? '恢复完成'
          : job.total === 0
            ? '无需优化'
            : '优化完成',
      content: optimizationResult.value,
      showCancel: false,
      confirmText: '知道了',
    })
  }

  if (job?.status !== 'running') {
    notifyOptimizationCompletion = false
  }
})
const indexTermsEffort = computed(() =>
  knowledgeTaskEffort(
    indexTermsModel.value,
    snapshot.value?.settings.indexTermsEffort,
  ),
)
const notice = ref('')
const chatFolder = ref<{ path: string; selfSpeaker: string }>()
const chatFolderAnalysis = computed(() => snapshot.value?.chatFolderAnalysis)
const chatFolderAvailable = computed(() =>
  Boolean(snapshot.value?.nativeOpen && chatFolderAnalysis.value !== undefined),
)
const chatFolderSource = computed(() => {
  const status = chatFolderAnalysis.value

  return status?.status === 'ready'
    ? sourceList.value.find(({ id }) => id === status.sourceId)
    : undefined
})
const {
  analysis,
  running,
  personalFindings,
  analysisScope,
  analysisScopes,
  analysisCount,
  analysisNoteCount,
  analyzableSources,
  analysisQuery,
  analysisSources,
  allAnalysisVisibleSelected,
  modelId,
  modelEffort,
  modelAgent,
  selected,
  answers,
  correctionOpen,
  correction,
  selectAnalysisModel,
  includeSource,
  removeSource,
  toggleSource,
  selectVisibleAnalysisSources,
  analyze,
  correctAnalysis,
  askProfile,
  generate,
} = useKnowledgeAnalysis(workspace, notice)
const correctionLimit = 4000
const correctionTooLong = computed(
  () => correction.value.trim().length > correctionLimit,
)
const currentSource = computed(() =>
  preview.value?.sourceId && !preview.value.folderEntry
    ? sourceList.value.find((item) => item.id === preview.value?.sourceId)
    : undefined,
)
const editingSource = ref(false)

watch(
  () => preview.value?.sourceId,
  () => {
    editingSource.value = false
  },
)
/** Save a dated reflection alongside its original source.
 * @param text Follow-up reflection entered in the preview.
 */
async function saveReflection(text: string) {
  const source = currentSource.value

  if (!source || !text) {
    return
  }

  await perform(async () => {
    const date = knowledgeCaptureDate()
    const { id } = await transport.request<{ id: string }>('knowledge.import', {
      reflectionOf: source.id,
      date,
      text,
      format: 'markdown',
    })

    await refresh()

    if (currentSource.value?.id === source.id) {
      await loadPreview('source', id)

      notice.value = '心得已保存'
    }
  })
}
/** Return the category used in the source list and preview.
 * @param source Material or registered project folder.
 */
function sourceCategory({ type, folder }: KnowledgeSource) {
  return folder ? projectFilter : knowledgeSourceCategory(type)
}

const filteredSources = computed(() =>
  (results.value ?? sourceList.value).filter(
    (source) =>
      !sourceFilter.value || sourceCategory(source) === sourceFilter.value,
  ),
)

const {
  page: sourcePage,
  pageCount: sourcePageCount,
  pageItems: visibleSources,
} = useKnowledgePagination(filteredSources)
const {
  page: analysisSourcePage,
  pageCount: analysisSourcePageCount,
  pageItems: visibleAnalysisSources,
} = useKnowledgePagination(analysisSources)

watch(sourceFilter, () => {
  sourcePage.value = 1
})

watch(
  () => query.value.trim(),
  () => {
    sourcePage.value = 1
  },
)

watch([analysisQuery, analysisScope], () => {
  analysisSourcePage.value = 1
})
const noteFilter = ref<'all' | KnowledgeEntryCategory>('all')
const noteSection = ref('')
const noteQuery = ref('')
const noteSearchTerm = computed(() => noteQuery.value.trim().toLowerCase())
const editingNoteSection = ref('')
const noteSectionDraft = ref('')
const savingNoteSection = ref(false)
const noteSectionError = ref('')
const noteFilters = [
  { value: 'all', label: '全部' },
  ...Object.keys(knowledgeEntryCategories)
    .filter(isKnowledgeEntryCategory)
    .map((value) => ({ value, label: knowledgeEntryCategories[value] })),
] as const
const activeNoteCategory = computed(() =>
  isKnowledgeEntryCategory(props.page) ? props.page : noteFilter.value,
)
const notePage = computed(
  () => props.page === 'notes' || isKnowledgeEntryCategory(props.page),
)
const listPage = computed(
  () => notePage.value || props.page === 'overview' || props.page === 'sources',
)
const searchPage = ref<KnowledgeSearchPage>()
const searching = ref(false)
const searchError = ref('')
const searchTerm = computed(() => {
  if (!props.connected || !snapshot.value || importOpen.value) {
    return ''
  }

  if (props.page === 'overview') {
    return homeQuery.value.trim()
  }

  return props.page === 'sources' ? query.value.trim() : ''
})
let searchTimer: ReturnType<typeof setTimeout> | undefined
let searchRevision = 0

/** 加载当前搜索结果，忽略切换页面或搜索词后返回的旧响应。
 * @param more 是否继续加载首页搜索结果。
 */
async function searchLibrary(more = false) {
  const term = searchTerm.value
  const page = props.page
  const offset = more ? searchPage.value?.next : 0

  if (!term || searching.value || offset == null) {
    return
  }

  clearTimeout(searchTimer)
  const revision = ++searchRevision

  /** 确认查询仍属于当前页面及搜索词。 */
  function isCurrentSearch() {
    return (
      revision === searchRevision &&
      searchTerm.value === term &&
      props.page === page
    )
  }

  searching.value = true

  searchError.value = ''

  try {
    if (page === 'overview' && snapshot.value?.librarySearchVersion) {
      const matches = await transport.request<KnowledgeSearchPage>(
        'knowledge.search',
        { query: term, offset },
      )

      if (isCurrentSearch()) {
        searchPage.value = {
          entries: [
            ...(more ? (searchPage.value?.entries ?? []) : []),
            ...matches.entries,
          ],
          next: matches.next,
        }
      }

      return
    }

    const matches = await transport.request<KnowledgeSnapshot>(
      'knowledge.status',
      { query: term },
    )

    if (isCurrentSearch()) {
      if (page === 'overview') {
        searchPage.value = {
          entries: matches.sources.map(({ id, title, date }) => ({
            kind: 'source',
            id,
            title,
            date,
          })),
          next: null,
        }
      } else {
        results.value = matches.sources

        sourcePage.value = 1
      }
    }
  } catch (cause) {
    if (isCurrentSearch()) {
      searchError.value =
        cause instanceof Error ? cause.message : '搜索失败，请重试'
    }
  } finally {
    if (isCurrentSearch()) {
      searching.value = false
    }
  }
}

watch(
  [searchTerm, () => props.page, () => snapshot.value?.librarySearchVersion],
  ([term], _previous, onCleanup) => {
    searchPage.value = undefined

    results.value = undefined

    searchError.value = ''

    searching.value = false

    if (term) {
      searchTimer = setTimeout(() => void searchLibrary(), 220)
    }

    onCleanup(() => {
      clearTimeout(searchTimer)

      searchRevision++
    })
  },
)
const latestPersona = computed(() =>
  snapshot.value?.documents.find(
    ({ category }) => category === knowledgePersonaCategory,
  ),
)
const personaDraft = computed(() =>
  analysis.value?.findings.find(
    ({ category }) => category === knowledgePersonaCategory,
  ),
)
const otherFindings = computed(() =>
  (analysis.value?.findings ?? []).filter(
    ({ category }) => category !== knowledgePersonaCategory,
  ),
)
const publishedPersona = ref<string>()
const personaError = ref('')
const personaReload = ref(0)
const openPersonaId = computed(() =>
  props.connected && props.page === 'profile' && step.value === 'generate'
    ? latestPersona.value?.id
    : undefined,
)

watch(
  [() => props.page, () => Boolean(snapshot.value)],
  ([page], [previousPage]) => {
    if (
      page === 'profile' &&
      (previousPage !== 'profile' || step.value === 'import')
    ) {
      step.value =
        latestPersona.value || personaDraft.value ? 'generate' : 'import'
    }
  },
  { immediate: true },
)

watch(
  [() => props.page, step],
  ([page, workflowStep]) => {
    if (page === 'profile' && workflowStep === 'generate') {
      void pageScroll.value?.scrollTo(0)
    }
  },
  { flush: 'post' },
)

watch([openPersonaId, personaReload], async ([id], _previous, onCleanup) => {
  publishedPersona.value = undefined

  personaError.value = ''

  if (!id) {
    return
  }
  let active = true

  onCleanup(() => {
    active = false
  })

  try {
    const { markdown } = await transport.request<{ markdown: string }>(
      'knowledge.document',
      { id },
    )

    if (active) {
      publishedPersona.value = markdown
    }
  } catch (cause) {
    if (active) {
      personaError.value =
        cause instanceof Error ? cause.message : '无法读取 persona-core.md'
    }
  }
})

const notes = computed(() =>
  (snapshot.value?.documents ?? []).filter(({ category }) =>
    isKnowledgeEntryCategory(category),
  ),
)
const notesInTab = computed(() =>
  notes.value.filter(
    ({ category }) =>
      activeNoteCategory.value === 'all' ||
      category === activeNoteCategory.value,
  ),
)
const filteredNotes = computed(() =>
  notesInTab.value.filter(
    ({ section, title }) =>
      (!noteSection.value || section === noteSection.value) &&
      (!noteSearchTerm.value ||
        title.toLowerCase().includes(noteSearchTerm.value)),
  ),
)
const previewNotes = computed(() =>
  props.page === 'overview' || browseFullList.value
    ? notes.value
    : filteredNotes.value,
)
const previewChapters = computed(() => {
  const entry = visiblePreview.value

  if (
    entry?.sourceId &&
    !entry.folderEntry &&
    (props.page === 'sources' || props.page === 'overview')
  ) {
    const sources =
      props.page === 'overview' || browseFullList.value
        ? sourceList.value
        : filteredSources.value

    return knowledgeChapters(sources, entry.sourceId, sourceCategory)
  }
  const created = createdNote.value
  const documentId =
    entry?.documentId ??
    (created && created.entry === entry ? created.id : undefined)

  if (documentId && (notePage.value || props.page === 'overview')) {
    return knowledgeChapters(
      previewNotes.value,
      documentId,
      ({ category, section }) => JSON.stringify([category, section || '']),
    )
  }

  return undefined
})
const recentDocuments = computed(
  () => snapshot.value?.documents.slice(0, 8) ?? [],
)
const profileDocuments = computed(() =>
  (snapshot.value?.documents ?? []).filter(
    ({ id, category }) =>
      id !== latestPersona.value?.id &&
      (category === 'daily' || isKnowledgeProfileCategory(category)),
  ),
)
const {
  page: noteListPage,
  pageCount: noteListPageCount,
  pageItems: visibleNotes,
} = useKnowledgePagination(filteredNotes)
const {
  page: profileDocumentPage,
  pageCount: profileDocumentPageCount,
  pageItems: visibleProfileDocuments,
} = useKnowledgePagination(profileDocuments)

watch([activeNoteCategory, noteSection, noteSearchTerm], () => {
  noteListPage.value = 1
})

watch(
  [sourcePage, sourceFilter, results],
  () => {
    void sourceListScroll.value?.scrollTo(0)
  },
  { flush: 'post' },
)

watch(
  [noteListPage, activeNoteCategory, noteSection, noteSearchTerm],
  () => {
    void noteListScroll.value?.scrollTo(0)
  },
  { flush: 'post' },
)

/** 翻页后将列表起点滚动到可视区。
 * @param id 对应列表起点的元素 ID。
 */
async function scrollToList(id: string) {
  listScrollTarget.value = ''

  await nextTick()

  listScrollTarget.value = id
}

/** 切换画像与每日总结的页码并回到列表起点。
 * @param page 目标页码。
 */
function changeProfileDocumentPage(page: number) {
  profileDocumentPage.value = page

  void scrollToList('knowledge-profile-document-start')
}

const noteSections = computed(() => [
  ...new Set(notes.value.flatMap(({ section }) => (section ? [section] : []))),
])
const visibleNoteSections = computed(() => [
  ...new Set(
    notesInTab.value.flatMap(({ section }) => (section ? [section] : [])),
  ),
])

watch(visibleNoteSections, (sections) => {
  if (noteSection.value && !sections.includes(noteSection.value)) {
    noteSection.value = ''
  }

  if (
    editingNoteSection.value &&
    !sections.includes(editingNoteSection.value)
  ) {
    cancelNoteSectionEdit()
  }
})
const notesEmpty = computed(
  () =>
    Boolean(snapshot.value) && notePage.value && !filteredNotes.value.length,
)
const sourcesEmpty = computed(
  () =>
    props.page === 'sources' &&
    Boolean(snapshot.value) &&
    !importOpen.value &&
    (!searchTerm.value || results.value !== undefined) &&
    !filteredSources.value.length,
)

watch(
  () => {
    if (!snapshot.value) {
      return
    }

    const { dailyRecordSoul, dailyEnabled, dailyTime, modelId } =
      snapshot.value.settings

    return { dailyRecordSoul, dailyEnabled, dailyTime, modelId }
  },
  (value, previous) => {
    if (value && JSON.stringify(value) !== JSON.stringify(previous)) {
      settings.value = { ...value }
    }
  },
)

watch(
  [() => props.page, () => props.connected, () => props.modelSettingsOpen],
  ([page, connected, settingsOpen]) => {
    if (
      connected &&
      !settingsOpen &&
      (page === 'profile' || page === 'settings')
    ) {
      void refreshModels()
    }
  },
  { immediate: true },
)

/** Refresh library metadata and the model picker on pages that use it. */
function refreshPage() {
  void perform(refresh)

  if (props.page === 'profile' || props.page === 'settings') {
    void refreshModels()
  }
}

watch([() => props.page, noteFilter, noteSection], () => {
  closePreview()

  notice.value = ''

  importOpen.value = false

  chatFolder.value = undefined
})

onBeforeUnmount(closePreview)

/** 用户明确同意后才保存带有隐私内容的聊天记录。 */
async function confirmChatImport() {
  const { confirm } = await showDialog({
    title: '保存聊天记录前确认',
    content:
      '聊天记录可能包含你和他人的隐私。请仅收录你有权处理的内容，先遮去手机号、地址、账号等敏感信息。正文及选择的原件会保存到电脑的 CodeR 资料库，可在资料库删除。之后选择分析时，选中的正文会发送给所选模型。',
    confirmText: '确认保存',
  })

  return confirm
}

/** Choose a computer directory before asking permission to send its contents.
 * @param selfSpeaker Nickname already entered in the chat import form.
 */
async function chooseChatFolder(selfSpeaker: string) {
  await perform(async () => {
    const page = props.page
    const folder = await selectNativeDirectory()

    if (folder && props.page === page) {
      chatFolder.value = { path: folder.path, selfSpeaker }

      void refreshModels()
    }
  })
}

/** Submit the confirmed directory and let the library poll its progress.
 * @param input Speaker identity and model chosen in the confirmation dialog.
 */
async function analyzeChatFolder(input: {
  selfSpeaker: string
  modelId: string
}) {
  await perform(async () => {
    if (!chatFolder.value || !snapshot.value) {
      return
    }
    const status = await transport.request<KnowledgeChatFolderAnalysis>(
      'knowledge.chatFolderAnalyze',
      { ...input, path: chatFolder.value.path, confirmed: true },
    )

    snapshot.value = { ...snapshot.value, chatFolderAnalysis: status }

    chatFolder.value = undefined
  })
}

/** Save selected import text and keep it available to the analysis step.
 * @param source Form values or questionnaire result.
 */
async function saveSource(source: KnowledgeCapture) {
  await perform(async () => {
    const { file, images, ...materials } = source

    if (
      source.type === 'conversation' &&
      (source.text.trim() || file) &&
      !(await confirmChatImport())
    ) {
      return
    }

    if (
      file &&
      file.size > knowledgeImportWarningBytes &&
      !(await confirmLargeImport(file.size))
    ) {
      return
    }
    const page = props.page
    let id: string

    try {
      importProgress.value = file ? 0 : undefined
      const saved = await withSourceImages(images, (imageFields) => {
        const payload = { ...materials, ...imageFields }

        return file
          ? saveKnowledgeFile(file, payload, (value) => {
              importProgress.value = value
            })
          : transport.request<{ id: string }>('knowledge.import', payload)
      })

      id = saved.id
    } finally {
      importProgress.value = undefined
    }

    importForm.value?.reset()

    questionnaireOpen.value = false

    importOpen.value = false

    results.value = undefined

    await refresh()
    const saved = sourceList.value.find((entry) => entry.id === id)

    if (
      canAnalyzeKnowledgeSource(
        saved ?? { ...source, bytes: source.text.trim().length },
      )
    ) {
      includeSource(id)
    }

    if (
      page === 'profile' &&
      props.page === page &&
      source.type === 'conversation'
    ) {
      if (selected.value.includes(id)) {
        analysisQuery.value = ''

        step.value = 'analyze'
      } else {
        notice.value =
          '已保存原件，未读到聊天正文。请粘贴聊天记录或选择文本文件后再分析。'

        return
      }
    }

    if (page === 'sources' && props.page === page) {
      browseFullList.value = true

      await loadPreview('source', id).catch(() => {
        if (props.page === page) {
          preview.value = {
            title: source.title,
            text: source.text,
            sourceId: id,
            file: saved?.file,
            url: saved?.url,
          }
        }
      })
    }

    notice.value = saved
      ? '资料已保存 · ' + sourceAvailability(saved)
      : '资料已保存'
  })
}

/** 保存资料的编辑内容，并同步列表及预览。
 * @param source 编辑表单中的正文和资料信息。
 * @param options 快捷保存后保留编辑器并确认附件状态。
 */
async function saveSourceEdit(
  source: KnowledgeCapture,
  options?: KnowledgeSourceSaveOptions,
) {
  const existing = currentSource.value

  if (props.page === 'overview' || !existing || !preview.value) {
    return
  }
  const originalText = preview.value.text

  await perform(async () => {
    notice.value = ''

    const changingCategory = source.type !== existing.type

    if (changingCategory && !snapshot.value?.sourceCategoryEditing) {
      throw new Error('请更新电脑代理后再修改资料分类')
    }

    if (
      ((existing.type === 'conversation' && source.text !== originalText) ||
        (source.type === 'conversation' && changingCategory)) &&
      source.text.trim() &&
      !(await confirmChatImport())
    ) {
      return
    }

    const { images, uploadOriginals, ...materials } = source
    const saved = await withOriginalUploads(uploadOriginals, (originals) =>
      withSourceImages(images, (imageFields) =>
        transport.request<KnowledgeNoteSaveResult>('knowledge.editSource', {
          ...materials,
          ...imageFields,
          ...originals,
          id: existing.id,
          file: undefined,
        }),
      ),
    )

    await verifyRemovedOriginals(
      existing.id,
      'source',
      source.removeOriginalAttachmentIds,
      saved,
    )

    if (preview.value?.sourceId === existing.id) {
      await loadPreview('source', existing.id)

      if (options?.keepEditing) {
        options.onSaved({
          ...saved,
          images: preview.value?.images ?? saved.images,
        })
      } else {
        editingSource.value = false
      }
    }

    await refresh()

    const updated = sourceList.value.find(({ id }) => id === existing.id)

    if (updated) {
      updateSearchSource(existing.id, updated)
    }

    notice.value = saved.warning || '资料已更新'
  })
}

/** Check that the connected agent actually applied the requested removals.
 * @param articleId Saved article identifier.
 * @param kind Knowledge source or note.
 * @param ids Attachments removed in the editor.
 * @param saved Result returned by the agent after writing the article.
 */
async function verifyRemovedOriginals(
  articleId: string,
  kind: 'source' | 'document',
  ids: string[] | undefined,
  saved: KnowledgeNoteSaveResult,
) {
  const unconfirmed = ids?.filter(
    (id) => !saved.removedOriginalAttachmentIds?.includes(id),
  )

  if (!unconfirmed?.length) {
    return
  }
  const current = await transport.request<{ id: string }[]>(
    'knowledge.articleAttachments',
    {
      id: articleId,
      kind,
    },
  )

  if (current.some(({ id }) => unconfirmed.includes(id))) {
    throw new Error('电脑端仍保留这些附件，请更新或重启电脑代理后重试。')
  }
}

/** Keep uploaded originals available until the article mutation completes.
 * @param upload Upload selected files for the current editor.
 * @param persist Save the article with those original attachment identifiers.
 */
async function withOriginalUploads<T>(
  upload: KnowledgeCapture['uploadOriginals'],
  persist: (fields: { originalAttachmentIds?: string[] }) => Promise<T>,
) {
  if (!upload) {
    return persist({})
  }
  const files = await upload()

  try {
    return await persist({ originalAttachmentIds: files.map(({ id }) => id) })
  } finally {
    for (const { id } of files) {
      void transport
        .request('attachment.cancel', {
          projectId: knowledgeNoteAttachmentScope,
          id,
        })
        .catch(() => {})
    }
  }
}

/** Keep inline uploads available until the source mutation completes.
 * @param images References and the pending image upload for this source.
 * @param persist Source save action.
 */
async function withSourceImages<T>(
  images: KnowledgeCapture['images'],
  persist: (fields: {
    keepImages?: string[]
    knownImages?: string[]
    attachmentIds?: string[]
  }) => Promise<T>,
) {
  if (!images) {
    return persist({})
  }
  const attachments = await images.upload()

  try {
    return await persist({
      keepImages: images.keepImages,
      knownImages: images.knownImages,
      ...(attachments.length && {
        attachmentIds: attachments.map(({ id }) => id),
      }),
    })
  } finally {
    for (const { id } of attachments) {
      void transport
        .request('attachment.cancel', {
          projectId: knowledgeNoteAttachmentScope,
          id,
        })
        .catch(() => {})
    }
  }
}

/** Save informal self-assessment answers as an optional source.
 * @param text Completed questionnaire and scored tendencies.
 */
function saveQuestionnaire(text: string) {
  const date = knowledgeCaptureDate()

  void saveSource({
    title: '四维人格倾向自评',
    type: 'questionnaire',
    date,
    text,
    daily: false,
  })
}

/** Change which day's summary may use a previously imported source.
 * @param source Existing library source.
 * @param daily Whether the user has authorized daily summarization.
 */
async function setSourceDaily(source: KnowledgeSource, daily: boolean) {
  await perform(async () => {
    await transport.request('knowledge.sourceDaily', { id: source.id, daily })

    await refresh()

    updateSearchSource(source.id, { ...source, daily })
  })
}

/** Update a source already present in either search view after a successful write.
 * @param id Edited or deleted source identifier.
 * @param source Current metadata, or undefined when the source was deleted.
 */
function updateSearchSource(id: string, source?: KnowledgeSource) {
  results.value = results.value?.flatMap((item) => {
    if (item.id !== id) {
      return [item]
    }

    return source ? [source] : []
  })

  if (searchPage.value) {
    searchPage.value = {
      ...searchPage.value,
      entries: searchPage.value.entries.flatMap((item) => {
        if (item.kind !== 'source' || item.id !== id) {
          return [item]
        }

        return source
          ? [{ ...item, title: source.title, date: source.date }]
          : []
      }),
    }
  }
}

/** Close the dialog and disregard any pending read.
 */
function closePreview() {
  previewRead.value = undefined

  preview.value = undefined

  createdNote.value = undefined

  browseFullList.value = false
}

/** Read the next entry while leaving the current preview visible.
 * @param entry Header and identity available before reading the full entry.
 * @param read Read the current entry on the connected computer.
 */
async function openPreviewRead(
  entry: KnowledgePreviewEntry,
  read: PreviewRead['read'],
) {
  const request = { entry, read }

  notice.value = ''

  error.value = ''

  previewRead.value = request

  try {
    if (!props.connected) {
      throw new Error('电脑未连接，连接后可重试')
    }
    const loaded = await read()

    if (previewRead.value === request) {
      preview.value = loaded

      previewRead.value = undefined
    }
  } catch (cause) {
    if (previewRead.value === request) {
      previewRead.value = {
        ...request,
        error: (cause instanceof Error && cause.message) || '无法读取正文',
      }

      preview.value = undefined
    }
  }
}

/** Retry the entry still shown in the detail dialog. */
function retryPreview() {
  const request = previewRead.value

  if (request?.error) {
    void openPreviewRead(request.entry, request.read)
  }
}

/** Read the selected source or published section.
 * @param kind Type of library entry to read.
 * @param id Selected entry identifier.
 * @param title Title already shown in the referring entry.
 */
function openPreview(kind: 'source' | 'document', id: string, title?: string) {
  const item =
    kind === 'source'
      ? sourceList.value.find((source) => source.id === id)
      : snapshot.value?.documents.find((document) => document.id === id)

  return openPreviewRead(
    {
      title: title || item?.title || (kind === 'source' ? '资料详情' : '笔记'),
      text: '',
      sourceId: kind === 'source' ? id : undefined,
      documentId: kind === 'document' ? id : undefined,
    },
    () => readPreviewEntry(kind, id),
  )
}

/** Open the adjacent entry through the regular preview reader.
 * @param direction Direction within the current category.
 */
function openChapter(direction: KnowledgeChapterDirection) {
  const chapter = previewChapters.value?.[direction]

  if (
    chapter &&
    props.connected &&
    !busy.value &&
    !switchingPreview.value &&
    !editingSource.value
  ) {
    void openPreview(
      visiblePreview.value?.sourceId ? 'source' : 'document',
      chapter.id,
      chapter.title,
    )
  }
}

/** 从画像依据打开原始笔记或资料。
 * @param id 分析结果中引用的材料标识。
 */
function openAnalysisSource(id: string) {
  const source = analyzableSources.value.find((item) => item.id === id)

  if (!source) {
    error.value = '这份依据已删除或不可用'

    return
  }

  return openPreview(
    source.noteCategory ? 'document' : 'source',
    id,
    source.title,
  )
}

/** Open the classified library and refresh its local index on the connected computer. */
async function openSourcesDirectory() {
  await perform(async () => {
    await transport.request('knowledge.openSourcesDirectory')

    notice.value = '已在电脑打开资料目录'
  })
}

/** Refresh an entry after a successful write.
 * @param kind 已入库资料或整理条目。
 * @param id 资料或条目的标识。
 */
async function loadPreview(kind: 'source' | 'document', id: string) {
  const page = props.page
  const previous = preview.value
  const entry = await readPreviewEntry(kind, id)

  if (props.page === page && preview.value === previous && !previewRead.value) {
    preview.value = entry
  }
}

/** Read the registered material and normalize its preview data.
 * @param kind 已入库资料或整理条目。
 * @param id 资料或条目的标识。
 */
async function readPreviewEntry(kind: 'source' | 'document', id: string) {
  const value = await transport.request<{
    title: string
    text?: string
    citations?: KnowledgeCitation[]
    images?: KnowledgeNoteImage[]
    section?: string
    markdown?: string
    formattedMarkdown?: string
    url?: string
    file?: KnowledgeOriginalFile
    format?: KnowledgeSource['format']
    folder?: KnowledgeSource['folder']
  }>('knowledge.' + kind, { id })

  if (!value?.title) {
    throw new Error(
      kind === 'source' ? '资料不存在或不可用' : '笔记不存在或不可用',
    )
  }

  return {
    images: value.images,
    formattedMarkdown: value.formattedMarkdown,
    section: value.section,
    citations: value.citations,
    title: value.title,
    text: value.text ?? value.markdown ?? '',
    url: value.url,
    file: value.file,
    folder: value.folder,
    markdown:
      Boolean(value.formattedMarkdown) ||
      kind === 'document' ||
      value.format === 'markdown' ||
      isKnowledgeMarkdown(value.file?.name),
    sourceId: kind === 'source' ? id : undefined,
    documentId: kind === 'document' ? id : undefined,
  }
}

/** Download a saved original or an individual project file.
 * @param id 资料标识。
 * @param file 原件名称和大小。
 * @param path 项目文件在登记目录中的相对路径。
 */
async function openFile(
  id: string,
  file: KnowledgeOriginalFile,
  path?: string,
) {
  await perform(() => openKnowledgeFile(id, file, path))
}

/** 导出整库 ZIP。由所连接的代理决定保存到桌面或下载到当前设备。 */
async function exportLibrary() {
  await perform(async () => {
    const context = preferences.agentContext

    exporting.value = true

    notice.value = ''

    try {
      const backup = await transport.request<
        { name: string } | KnowledgeBackupExport
      >('knowledge.export')

      if ('id' in backup) {
        exportProgress.value = 0
        const saved = await downloadKnowledgeBackup(
          backup,
          (progress) => {
            exportProgress.value = progress
          },
          () => preferences.agentContext === context,
        )

        if (saved) {
          notice.value = '已导出知识库 · ' + backup.name
        }
      } else {
        notice.value = '已保存到电脑桌面 · ' + backup.name
      }
    } finally {
      exporting.value = false

      exportProgress.value = undefined
    }
  })
}

/** 选择 CodeR 的整库 ZIP，确认后还原并刷新知识库。 */
async function restoreLibrary() {
  await perform(async () => {
    const context = preferences.agentContext
    const [file] = await pickAttachments('file', {
      accept: '.zip,application/zip',
      multiple: false,
    })

    if (!file) {
      return
    }

    try {
      if (!new RegExp('\\.zip$', 'i').test(file.name)) {
        throw new Error('请选择 CodeR 导出的知识库 ZIP')
      }
      const { confirm } = await showDialog({
        title: '导入知识库',
        content: snapshot.value?.backupDownload
          ? '将用所选 ZIP 还原知识库。现有资料会先备份成独立 ZIP，保存在服务器。'
          : '将用所选 ZIP 还原知识库。现有资料会先备份成独立 ZIP，保存到连接电脑的桌面。',
        confirmText: '确认导入',
      })

      if (!confirm || !props.connected) {
        return
      }

      if (preferences.agentContext !== context) {
        throw new Error('连接的电脑已更换，请重新选择知识库备份')
      }

      notice.value = ''

      restoreProgress.value = 0
      const result = await restoreKnowledgeFile(file, (progress) => {
        restoreProgress.value = progress
      })

      query.value = ''

      results.value = undefined

      notice.value =
        '知识库已还原' +
        (result.previousBackup
          ? '。导入前备份已保存到' +
            (result.previousBackupDirectory
              ? '服务器 · ' + result.previousBackupDirectory + '/'
              : '电脑桌面 · ') +
            result.previousBackup
          : '') +
        (result.detachedFolders ? '。外部项目文件夹需重新添加。' : '')

      await refresh()
    } finally {
      file.dispose()

      restoreProgress.value = undefined
    }
  })
}

/** 导出已发布的最新思考与决策指南。 */
async function exportPersona() {
  const document = latestPersona.value

  if (!document) {
    return
  }

  await perform(async () => {
    const { markdown } = await transport.request<{ markdown: string }>(
      'knowledge.document',
      { id: document.id },
    )

    await saveExportFile(
      knowledgePersonaCategory + '.md',
      exportUtf8(markdown),
      'text/markdown;charset=utf-8',
    )
  })
}

/** Invoke the computer's native viewer or open a containing directory.
 * @param id 附件或项目资料标识。
 * @param path 项目文件相对路径，空字符串代表登记的根目录。
 */
async function openNativeFile(id: string, path?: string) {
  await perform(async () => {
    const result = await transport.request<{
      opened?: boolean
      error?: string
    }>(path === undefined ? 'knowledge.fileOpen' : 'knowledge.folderOpen', {
      id,
      path,
    })

    if (!result.opened) {
      throw new Error(result.error || '无法在电脑上打开资料')
    }
  })
}

/** Confirm a large import before writing to the knowledge store.
 * @param bytes Total bytes selected for this import.
 */
async function confirmLargeImport(bytes: number) {
  return (
    await showDialog({
      title: '文件已超过 1 GB',
      content:
        '本次约 ' +
        (bytes / 1024 ** 3).toFixed(2) +
        ' GB，将复制到 .coder。' +
        (props.storageMigrationAvailable
          ? '若当前磁盘空间有限，建议先到设置中迁移存储。'
          : '请确认资料盘有足够的可用空间。'),
      confirmText: '确认添加',
    })
  ).confirm
}

/** Register the selected project directory.
 */
async function registerFolder() {
  await perform(async () => {
    const selected = await selectNativeDirectory()

    if (!selected) {
      return
    }

    notice.value = '正在添加项目文件夹…'
    let id: string

    try {
      const result = await transport.request<{ id: string }>(
        'knowledge.folderAdd',
        selected,
      )

      id = result.id
    } finally {
      notice.value = ''
    }

    results.value = undefined

    await refresh()

    if (props.page === 'sources') {
      sourcePage.value = 1

      await loadPreview('source', id)
    }

    notice.value = '项目路径已添加'
  })
}

/** Read a project file's metadata and available text.
 * @param id 登记的项目文件夹标识。
 * @param path 文件在项目中的相对路径。
 */
function openFolderFile(id: string, path: string) {
  const title = path.split(new RegExp('[/\\\\]')).pop() || '项目文件'

  return openPreviewRead(
    { title, text: '', sourceId: id, folderEntry: path },
    async () => {
      const value = await transport.request<{
        title: string
        text: string
        file: KnowledgeOriginalFile
        folder: { path: string }
      }>('knowledge.folderPreview', { id, path })

      if (!value?.title) {
        throw new Error('文件不存在或不可用')
      }

      return {
        ...value,
        sourceId: id,
        folderEntry: path,
        markdown: isKnowledgeMarkdown(value.title),
      }
    },
  )
}

/** Open an answer citation directly from the current library.
 * @param citation 已校验的资料引用。
 */
function openCitation(citation: KnowledgeCitation) {
  if (citation.kind === 'folderFile' && citation.path) {
    void openFolderFile(citation.id, citation.path)
  } else if (citation.kind !== 'folderFile') {
    void openPreview(citation.kind, citation.id, citation.title)
  }
}

watch(
  () => props.conversationCitation,
  (citation) => {
    if (citation) {
      openCitation(citation)
    }
  },
  { immediate: true, flush: 'post' },
)

/** Open a web link or a file reference from a knowledge preview.
 * @param url Stored resource link.
 */
function openOriginal(url: string) {
  try {
    const link = resourceLink(url)

    if (link.kind === 'web') {
      openWebBrowser(link.target)
    } else {
      void openMessageResource(url, '')
    }
  } catch {
    error.value = '原文链接无效'
  }
}

/** Save the independent daily summary settings. */
async function saveSettings() {
  await perform(async () => {
    await transport.request('knowledge.configure', settings.value)

    await refresh()

    notice.value = '知识库设置已保存'
  })
}

/** Resolve the selected model's supported reasoning effort.
 * @param id Model selected in the shared picker.
 * @param effort Previously saved effort, if any.
 */
function knowledgeTaskEffort(id: string, effort = '') {
  return id
    ? resolveModelSettings(knowledgeTaskModels.value, id, effort, false).effort
    : ''
}

/** Set the extraction model and its default reasoning effort together.
 * @param id Model selected in the shared picker.
 */
function selectIndexTermsModel(id: string) {
  if (id !== indexTermsModel.value) {
    void saveIndexTermsSettings({ modelId: id, effort: knowledgeTaskEffort(id) })
  }
}

/** Save the model, reasoning effort or agent used for historical search terms.
 * @param update Changed extraction settings.
 */
async function saveIndexTermsSettings(update: {
  modelId?: string
  effort?: string
  agentId?: string
}) {
  await perform(async () => {
    const context = preferences.agentContext

    notice.value = ''
    const saved = await transport.request<KnowledgeSettings>(
      'knowledge.configureIndexTerms',
      update,
    )

    if (
      props.connected &&
      preferences.agentContext === context &&
      snapshot.value
    ) {
      snapshot.value = { ...snapshot.value, settings: saved }

      notice.value =
        update.modelId === '' ? '已清除搜索优化模型' : '搜索优化设置已保存'
    }
  })
}

/** 打开搜索优化设置，已有模型时从同一个入口启动。 */
async function openSearchOptimization() {
  const context = preferences.agentContext

  emit('navigate', 'settings')

  await nextTick()

  if (props.page === 'settings' && preferences.agentContext === context) {
    await optimizeSearch()
  }
}

/** Run search optimization on the currently connected knowledge library. */
async function optimizeSearch() {
  if (!canOptimizeSearch.value) {
    return
  }

  await perform(async () => {
    const context = preferences.agentContext
    const modelId = indexTermsModel.value
    const destination = await transport.request<{
      label: string
      local: boolean
    }>('knowledge.segmentDestination', { modelId })

    if (
      !destination.local &&
      !(
        await showDialog({
          title: '使用线上模型优化搜索',
          content:
            '将把待优化资料的标题和正文分批发送给 ' + destination.label + '。',
          confirmText: '发送并优化',
        })
      ).confirm
    ) {
      return
    }

    if (
      !props.connected ||
      preferences.agentContext !== context ||
      indexTermsModel.value !== modelId
    ) {
      return
    }

    await startSearchJob('knowledge.optimizeSearch', context, {
      modelId,
      destination: destination.label,
      confirmOnline: !destination.local,
    })
  })
}

/** 确认后停止当前的搜索优化任务。 */
async function stopSearchOptimization() {
  await perform(async () => {
    const context = preferences.agentContext
    const jobId = searchOptimization.value?.jobId

    if (!optimizingSearch.value || !jobId) {
      return
    }

    const { confirm } = await showDialog({
      title: '停止优化？',
      content: '已优化的资料会保留，下次开始时继续处理剩余资料。',
      cancelText: '继续优化',
      confirmText: '停止优化',
    })

    if (confirm && props.connected && preferences.agentContext === context) {
      await startSearchJob('knowledge.stopSearchOptimization', context, { jobId })
    }
  })
}

/** 按资料原文恢复搜索索引。 */
async function restoreSearch() {
  await perform(() =>
    startSearchJob('knowledge.restoreSearch', preferences.agentContext),
  )
}

/** 启动任务，只对当前连接显示结果。
 * @param action 启动、停止优化或恢复搜索索引的请求。
 * @param context 发出请求时的电脑和账号。
 * @param payload 模型确认信息或待停止的任务编号。
 */
async function startSearchJob(
  action: 'knowledge.optimizeSearch' | 'knowledge.restoreSearch' | 'knowledge.stopSearchOptimization',
  context: string,
  payload?: { modelId: string; destination: string; confirmOnline: boolean } | { jobId: string },
) {
  const job = await transport.request<
    NonNullable<KnowledgeSnapshot['searchOptimization']> | null
  >(action, payload)

  if (props.connected && preferences.agentContext === context && snapshot.value) {
    notice.value = ''

    notifyOptimizationCompletion = action !== 'knowledge.stopSearchOptimization'

    setSearchOptimization(job ?? undefined)
  }
}

/** Start a blank note in the same dialog as an existing entry. */
function newNote() {
  if (savingNoteSection.value) {
    return
  }

  error.value = ''

  notice.value = ''

  browseFullList.value = true

  preview.value = { title: '新增条目', text: '', section: noteSection.value }
}

/** Persist the editor draft and refresh the active category.
 * @param draft Title, custom group and Markdown body.
 * @param id Registered ID after the first save, or undefined for a new note.
 */
async function saveNote(draft: KnowledgeNoteDraft, id?: string) {
  const current = preview.value
  const category =
    props.page === 'notes'
      ? noteFilter.value === 'all'
        ? 'knowledge'
        : noteFilter.value
      : props.page
  const attachments = await draft.upload()

  try {
    const saved = await withOriginalUploads(
      draft.uploadOriginals,
      (originals) =>
        transport.request<KnowledgeNoteSaveResult>(
          id ? 'knowledge.editNote' : 'knowledge.createNote',
          {
            ...(id ? { id } : { category }),
            ...originals,
            removeOriginalAttachmentIds: draft.removeOriginalAttachmentIds,
            title: draft.title,
            section: draft.section,
            markdown: draft.markdown,
            formattedMarkdown: draft.formattedMarkdown,
            keepImages: draft.keepImages,
            knownImages: draft.knownImages,
            returnImages: true,
            ...(attachments.length && {
              attachmentIds: attachments.map(({ id }) => id),
            }),
          },
        ),
    )

    await verifyRemovedOriginals(
      saved.id,
      'document',
      draft.removeOriginalAttachmentIds,
      saved,
    )

    if (saved.warning) {
      message.warning(saved.warning)
    }

    if (!saved.images && attachments.length) {
      const stored = await transport.request<KnowledgeNoteSaveResult>(
        'knowledge.document',
        { id: saved.id },
      )

      saved.images = stored.images
    }

    await refresh().catch(() => {})

    if (!id && current && preview.value === current && !previewRead.value) {
      createdNote.value = { entry: current, id: saved.id }
    }

    return saved
  } finally {
    for (const { id } of attachments) {
      void transport
        .request('attachment.cancel', {
          projectId: knowledgeNoteAttachmentScope,
          id,
        })
        .catch(() => {})
    }
  }
}

/** Enter inline edit mode for a custom category.
 * @param section Current custom category name.
 */
function editNoteSection(section: string) {
  if (busy.value || !props.connected || savingNoteSection.value) {
    return
  }

  editingNoteSection.value = section

  noteSectionDraft.value = section

  noteSectionError.value = ''
}

/** Close the category input and clear its validation message. */
function cancelNoteSectionEdit() {
  if (!savingNoteSection.value) {
    editingNoteSection.value = ''

    noteSectionError.value = ''
  }
}

/** Persist the inline edit once on blur or confirmation. */
async function saveNoteSection() {
  const from = editingNoteSection.value
  const name = noteSectionDraft.value
    .trim()
    .replace(new RegExp('\\s+', 'g'), ' ')

  if (!from || savingNoteSection.value) {
    return
  }

  if (!name || name === from) {
    cancelNoteSectionEdit()

    return
  }

  savingNoteSection.value = true

  noteSectionError.value = ''

  try {
    const renamed = await transport.request<{ name: string }>(
      'knowledge.renameNoteSection',
      { from, name },
    )

    if (snapshot.value) {
      snapshot.value = {
        ...snapshot.value,
        documents: snapshot.value.documents.map((entry) =>
          isKnowledgeEntryCategory(entry.category) && entry.section === from
            ? { ...entry, section: renamed.name }
            : entry,
        ),
      }
    }

    if (noteSection.value === from) {
      noteSection.value = renamed.name
    }

    editingNoteSection.value = ''
  } catch (cause) {
    noteSectionError.value =
      cause instanceof Error ? cause.message : '分类重命名失败'
  } finally {
    savingNoteSection.value = false
  }
}

/** Switch the active category from the top tabs.
 * @param category Category to show in the list.
 */
function selectNoteCategory(category: typeof noteFilter.value) {
  noteSection.value = ''

  noteFilter.value = category

  if (props.page !== 'notes') {
    emit('navigate', 'notes')
  }
}

/** Confirm removal of the captured list, updating each row after its successful deletion.
 * @param id Optional identifier for a single row.
 * @param title Display title of a single row.
 */
async function deleteDocument(id?: string, title?: string) {
  const ids = id ? [id] : filteredNotes.value.map((entry) => entry.id)

  if (!notePage.value || !ids.length || savingNoteSection.value) {
    return
  }
  const scope =
    props.page === 'notes'
      ? noteFilters.find((item) => item.value === noteFilter.value)?.label
      : knowledgePages[props.page]
  const label = noteSection.value ? `${scope} / ${noteSection.value}` : scope
  const noteTarget = noteSearchTerm.value
    ? `「${label}」中匹配「${noteQuery.value.trim()}」的`
    : `「${label}」中的全部`

  await perform(async () => {
    const { confirm } = await showDialog({
      title: id ? '删除条目' : '删除全部条目',
      content: id
        ? `确定删除「${title}」？删除后无法恢复。`
        : `确定删除${noteTarget} ${ids.length} 条笔记？删除后无法恢复。`,
      confirmText: '删除',
    })

    if (!confirm) {
      return
    }

    notice.value = ''

    for (const target of ids) {
      await transport.request('knowledge.deleteDocument', { id: target })

      if (snapshot.value) {
        snapshot.value = {
          ...snapshot.value,
          documents: snapshot.value.documents.filter(
            (entry) => entry.id !== target,
          ),
        }
      }
    }

    notice.value = '条目已删除'
  })
}

/** 确认后删除资料及 CodeR 保存的原件，并同步页面。
 * @param source 正在查看的资料。
 */
async function deleteSource(source: KnowledgeSource) {
  await perform(async () => {
    const { confirm } = await showDialog({
      title: '删除资料',
      content: source.folder
        ? `从资料库移除「${source.title}」的项目登记？原目录和文件会保留。`
        : `删除「${source.title}」及资料库保存的正文和原件副本？此操作无法恢复。已经生成的画像、总结和此前发给模型的内容不会随之删除。`,
      confirmText: '删除',
    })

    if (!confirm) {
      return
    }

    await transport.request('knowledge.deleteSource', { id: source.id })

    removeSource(source.id)

    updateSearchSource(source.id)

    if (preview.value?.sourceId === source.id) {
      closePreview()
    }

    if (snapshot.value) {
      snapshot.value = {
        ...snapshot.value,
        sources: sourceList.value.filter(({ id }) => id !== source.id),
      }
    }

    await refresh()

    notice.value = '资料已删除'
  })
}
</script>

<template>
  <AppScrollView
    ref="pageScroll"
    class="knowledge-scroll"
    :inert="visiblePreview || importOpen ? true : undefined"
    :scroll-into-view="listScrollTarget"
    :scroll-y="!listPage"
  >
    <KnowledgePageLayout :profile="page === 'profile'" :fill="listPage">
      <view class="knowledge-heading knowledge-page-header">
        <text class="knowledge-title">{{
          page === 'overview' ? '个人知识库' : knowledgePages[page]
        }}</text>
        <view class="knowledge-actions knowledge-page-header-actions">
          <button
            v-if="page === 'overview'"
            class="knowledge-secondary knowledge-icon-action"
            hover-class="none"
            role="button"
            tabindex="0"
            aria-label="新建资料"
            title="新建资料"
            @click="importOpen = true"
            @keydown.enter.prevent="importOpen = true"
            @keydown.space.prevent="importOpen = true"
          >
            <AppIcon name="plus" :size="18" svg />
          </button>
          <button
            v-if="
              page === 'overview' &&
              (snapshot?.desktopExport || snapshot?.backupDownload)
            "
            class="knowledge-secondary knowledge-backup-action"
            hover-class="none"
            role="button"
            :tabindex="busy || !connected ? -1 : 0"
            :aria-disabled="busy || !connected"
            aria-label="导出知识库"
            title="导出知识库"
            :disabled="busy || !connected"
            @click="exportLibrary"
            @keydown.enter.prevent="!busy && connected && exportLibrary()"
            @keydown.space.prevent="!busy && connected && exportLibrary()"
          >
            <AppIcon name="backup-download" :size="18" svg />
            <text>导出</text>
          </button>
          <button
            v-if="page === 'overview' && snapshot?.backupImport"
            class="knowledge-secondary knowledge-backup-action"
            hover-class="none"
            role="button"
            :tabindex="busy || !connected ? -1 : 0"
            :aria-disabled="busy || !connected"
            aria-label="导入知识库"
            title="导入知识库"
            :disabled="busy || !connected"
            @click="restoreLibrary"
            @keydown.enter.prevent="!busy && connected && restoreLibrary()"
            @keydown.space.prevent="!busy && connected && restoreLibrary()"
          >
            <AppIcon name="backup-upload" :size="18" svg />
            <text>导入</text>
          </button>
          <button
            v-if="page === 'overview' && snapshot?.searchOptimizationSupported"
            class="knowledge-secondary knowledge-icon-action"
            hover-class="none"
            role="button"
            :tabindex="busy || !connected ? -1 : 0"
            :aria-disabled="busy || !connected"
            aria-label="优化知识库搜索"
            title="优化知识库搜索"
            :disabled="busy || !connected"
            @click="openSearchOptimization"
            @keydown.enter.prevent="!busy && connected && openSearchOptimization()"
            @keydown.space.prevent="!busy && connected && openSearchOptimization()"
          >
            <AppIcon name="fast" :size="18" svg />
          </button>
          <button
            v-if="
              page === 'sources' &&
              snapshot?.organizedSources &&
              snapshot.nativeOpen
            "
            class="knowledge-secondary"
            hover-class="none"
            :disabled="busy || !connected"
            @click="openSourcesDirectory"
          >
            打开资料目录
          </button>
          <button
            class="knowledge-secondary knowledge-icon-action"
            :disabled="busy || !connected"
            hover-class="none"
            role="button"
            :tabindex="busy || !connected ? -1 : 0"
            :aria-disabled="busy || !connected"
            aria-label="刷新知识库"
            title="刷新知识库"
            @click="refreshPage"
            @keydown.enter.prevent="!busy && connected && refreshPage()"
            @keydown.space.prevent="!busy && connected && refreshPage()"
          >
            <AppIcon name="refresh" :size="18" svg />
          </button>
        </view>
      </view>

      <text v-if="!connected" class="knowledge-muted" role="status"
        >连接电脑后可使用个人知识库</text
      >
      <text v-if="error && !chatFolder" class="error-text" role="alert">{{
        error
      }}</text>
      <view v-if="connected && snapshot?.storageLow" class="knowledge-actions">
        <text class="error-text" role="status">资料盘剩余空间不足</text>
        <button
          v-if="storageMigrationAvailable"
          class="knowledge-secondary"
          hover-class="none"
          @click="emit('storage')"
        >
          存储迁移
        </button>
      </view>
      <text v-if="notice" class="knowledge-muted" role="status">{{
        notice
      }}</text>
      <text
        v-if="page === 'overview' && backupStatus"
        class="knowledge-muted"
        role="status"
        >{{ backupStatus }}</text
      >
      <AppLoadingState v-if="busy && !snapshot" message="正在读取个人知识库…" />
      <template
        v-if="connected && ['overview', 'sources', 'profile'].includes(page)"
      >
        <text
          v-if="chatFolderAnalysis?.status === 'running'"
          class="knowledge-muted"
          role="status"
        >
          {{
            chatFolderAnalysis.total
              ? '正在生成画像资料（' +
                chatFolderAnalysis.completed +
                '/' +
                chatFolderAnalysis.total +
                '）'
              : '正在读取聊天记录目录…'
          }}
        </text>
        <text
          v-else-if="chatFolderAnalysis?.status === 'failed'"
          class="error-text"
          role="alert"
        >
          {{ chatFolderAnalysis.error }}
        </text>
        <view v-else-if="chatFolderSource" class="knowledge-actions">
          <text class="knowledge-muted" role="status"
            >聊天画像资料已保存到 .coder</text
          >
          <button
            class="knowledge-secondary"
            hover-class="none"
            :disabled="busy"
            @click="openPreview('source', chatFolderSource.id)"
          >
            查看画像资料
          </button>
        </view>
      </template>

      <template v-if="page === 'overview'">
        <view class="knowledge-toolbar knowledge-home-search">
          <AppInput
            v-model="homeQuery"
            class="knowledge-search"
            label="搜索个人知识库资料"
            :placeholder="
              snapshot?.librarySearchVersion
                ? '搜索资料和笔记'
                : '搜索标题、链接或正文'
            "
            :maxlength="160"
            @confirm="searchLibrary()"
          />
        </view>
        <view
          v-if="searchPage"
          class="knowledge-form knowledge-search-results"
          aria-live="polite"
        >
          <text class="knowledge-muted">{{
            searchPage.entries.length
              ? '搜索结果'
              : '未找到「' + searchTerm + '」'
          }}</text>
          <AppScrollView
            v-if="searchPage.entries.length"
            class="knowledge-list-scroll"
            scroll-y
          >
            <view class="knowledge-search-entries">
              <button
                v-for="item in searchPage.entries"
                :key="item.id"
                class="knowledge-entry"
                @click="openPreview(item.kind, item.id)"
              >
                {{ item.title }} ·
                {{ item.kind === 'source' ? '资料' : '整理记录' }}
              </button>
            </view>
          </AppScrollView>
          <button
            v-if="searchPage.next !== null"
            class="knowledge-secondary"
            :disabled="busy || searching"
            @click="searchLibrary(true)"
          >
            更多结果
          </button>
        </view>
      </template>
      <view
        v-if="page === 'overview' && !searchTerm"
        class="knowledge-overview"
      >
        <view
          class="knowledge-overview-column"
          role="region"
          aria-label="最近资料"
        >
          <view class="knowledge-heading">
            <text class="knowledge-subtitle">最近资料</text>
            <button
              class="knowledge-secondary"
              hover-class="none"
              @click="emit('navigate', 'sources')"
            >
              {{ sourceList.length ? '查看全部资料' : '打开资料库' }}
            </button>
          </view>
          <AppScrollView
            v-if="sourceList.length"
            class="knowledge-list-scroll"
            scroll-y
          >
            <KnowledgeSourceRows
              class="knowledge-overview-rows"
              :sources="sourceList.slice(0, 5)"
              :native-open="snapshot?.nativeOpen"
              :disabled="busy || !connected"
              @preview="openPreview('source', $event)"
              @original="openOriginal"
              @file="openFile"
              @native="openNativeFile"
            />
          </AppScrollView>
          <text v-else-if="snapshot" class="knowledge-muted">还没有资料</text>
        </view>
        <view
          class="knowledge-overview-column"
          role="region"
          aria-label="最近整理"
        >
          <view class="knowledge-heading">
            <text class="knowledge-subtitle">最近整理</text>
            <button
              class="knowledge-secondary"
              hover-class="none"
              @click="emit('navigate', 'notes')"
            >
              查看笔记
            </button>
          </view>
          <AppScrollView
            v-if="recentDocuments.length"
            class="knowledge-list-scroll"
            scroll-y
          >
            <view class="knowledge-overview-rows">
              <KnowledgeDocumentRows
                :documents="recentDocuments"
                :disabled="!connected || busy"
                @preview="openPreview('document', $event)"
              />
            </view>
          </AppScrollView>
          <text
            v-if="snapshot && !recentDocuments.length"
            class="knowledge-muted"
            >暂无整理记录</text
          >
        </view>
      </view>

      <template v-if="page === 'sources'">
        <view class="knowledge-toolbar knowledge-source-toolbar">
          <AppInput
            v-model="query"
            class="knowledge-search"
            label="搜索资料"
            placeholder="搜索标题、链接或正文"
            :maxlength="160"
            @confirm="searchLibrary()"
          />
          <AppSelect
            v-model="sourceFilter"
            label="筛选资料类别"
            :options="sourceFilters"
          />
          <button
            v-if="sourceFilter === projectFilter && snapshot?.nativeOpen"
            class="knowledge-secondary"
            hover-class="none"
            :disabled="!connected || busy"
            @click="registerFolder()"
          >
            添加项目文件夹
          </button>
          <button
            v-if="sourceFilter !== projectFilter"
            class="knowledge-secondary knowledge-icon-action"
            hover-class="none"
            role="button"
            tabindex="0"
            aria-label="新建资料"
            title="新建资料"
            @click="importOpen = true"
            @keydown.enter.prevent="importOpen = true"
            @keydown.space.prevent="importOpen = true"
          >
            <AppIcon name="plus" :size="18" svg />
          </button>
        </view>
        <AppEmptyState
          v-if="sourcesEmpty"
          :message="query || sourceFilter ? '没有匹配的资料' : '还没有资料'"
        />
        <AppScrollView
          v-if="filteredSources.length && (!searchTerm || results)"
          ref="sourceListScroll"
          class="knowledge-list-scroll"
          scroll-y
        >
          <KnowledgeSourceRows
            can-delete
            :sources="visibleSources"
            :disabled="busy || !connected"
            :native-open="snapshot?.nativeOpen"
            @preview="openPreview('source', $event)"
            @original="openOriginal"
            @native="openNativeFile"
            @file="openFile"
            @delete="deleteSource"
          />
        </AppScrollView>
        <AppPagination
          v-if="!searchTerm || results"
          :page="sourcePage"
          :page-count="sourcePageCount"
          :disabled="busy || !connected"
          @change="sourcePage = $event"
        />
      </template>

      <text v-if="searchError" class="error-text" role="alert">{{
        searchError
      }}</text>
      <text
        v-else-if="searching && !searchPage"
        class="knowledge-muted"
        role="status"
        >正在搜索…</text
      >

      <template v-if="page === 'profile'">
        <AppSegmentedControl
          v-model="step"
          label="个人画像流程"
          :options="steps"
        />
        <text
          v-if="step === 'analyze' && analysis?.findings.length && !running"
          class="knowledge-muted"
        >
          {{ analysisNotice }}
        </text>

        <template v-if="step === 'import'">
          <KnowledgeImport
            ref="importForm"
            for-profile
            :busy="busy"
            :connected="connected"
            :growth="snapshot?.growthRecords"
            :persona="snapshot?.personaCore"
            :progress="importProgress"
            :source-images="snapshot?.sourceImages"
            :chat-folder-available="chatFolderAvailable"
            :chat-folder-running="chatFolderAnalysis?.status === 'running'"
            @save="saveSource"
            @chat-folder="chooseChatFolder"
          />
          <view class="knowledge-actions knowledge-capture-next">
            <button
              class="knowledge-capture-option"
              hover-class="none"
              :aria-expanded="questionnaireOpen"
              @click="questionnaireOpen = !questionnaireOpen"
            >
              {{ questionnaireOpen ? '收起自评' : '人格自评' }}
            </button>
            <button
              v-if="analyzableSources.length"
              class="knowledge-capture-option"
              hover-class="none"
              @click="step = 'analyze'"
            >
              从已有资料分析
            </button>
          </view>
          <KnowledgeQuestionnaire
            v-if="questionnaireOpen"
            :disabled="busy || !connected"
            @save="saveQuestionnaire"
          />
        </template>

        <template v-if="step === 'analyze'">
          <view class="knowledge-workflow-block">
            <text class="knowledge-label">分析模型</text>
            <TaskModelPicker
              label="分析模型"
              :models="modelCatalog"
              :model="modelId"
              :effort="modelEffort"
              :agent="modelAgent"
              fallback-to-default-agent
              :loading="modelsLoading"
              :disabled="running || busy || !connected"
              @model="selectAnalysisModel"
              @effort="modelEffort = $event"
              @agent="modelAgent = $event"
              @refresh="refreshModels"
            />
            <text class="knowledge-muted"
              >选中的资料、笔记与复盘正文和补充回答会发给所选模型。</text
            >
            <AppSegmentedControl
              v-model="analysisScope"
              class="knowledge-capture-types"
              label="画像资料范围"
              :options="analysisScopes"
              :disabled="running || busy"
            />
            <text class="knowledge-muted"
              >{{ analysisScope === 'all' ? '可分析' : '已选' }}
              {{ analysisCount }} 份资料{{
                analysisNoteCount
                  ? '，含 ' + analysisNoteCount + ' 篇笔记与复盘'
                  : ''
              }}{{
                analysisCount < 2 ? '，至少需要两份不同的资料。' : ''
              }}</text
            >
            <template v-if="analysisScope === 'selected'">
              <view class="knowledge-actions knowledge-analysis-selection">
                <button
                  class="knowledge-capture-option"
                  role="button"
                  hover-class="none"
                  :disabled="busy || running || allAnalysisVisibleSelected"
                  @click="selectVisibleAnalysisSources"
                >
                  {{ analysisQuery.trim() ? '全选筛选结果' : '全选' }}
                </button>
                <button
                  class="knowledge-capture-option"
                  role="button"
                  hover-class="none"
                  :disabled="busy || running || !selected.length"
                  @click="selected = []"
                >
                  清空
                </button>
              </view>
              <AppInput
                v-if="analyzableSources.length > 5"
                v-model="analysisQuery"
                label="筛选分析资料"
                placeholder="按标题或来源筛选"
              />
              <text v-if="!analysisSources.length" class="knowledge-muted">{{
                analysisQuery ? '没有符合条件的资料' : '请先收录资料。'
              }}</text>
              <view
                v-else
                :key="analysisSourcePage"
                class="knowledge-analysis-sources"
              >
                <button
                  v-for="source in visibleAnalysisSources"
                  :key="source.id"
                  class="knowledge-analysis-option"
                  role="checkbox"
                  hover-class="none"
                  :disabled="busy || running"
                  :tabindex="busy || running ? -1 : 0"
                  :aria-checked="selected.includes(source.id)"
                  :aria-label="source.title"
                  @click="toggleSource(source.id)"
                  @keydown.enter.prevent="toggleSource(source.id)"
                  @keydown.space.prevent="toggleSource(source.id)"
                >
                  <text class="knowledge-analysis-title">{{
                    source.title
                  }}</text>
                  <text class="knowledge-muted">{{
                    analysisSourceLabel(source)
                  }}</text>
                  <AppCheckboxMark :checked="selected.includes(source.id)" />
                </button>
              </view>
              <AppPagination
                :page="analysisSourcePage"
                :page-count="analysisSourcePageCount"
                :disabled="busy || running || !connected"
                @change="analysisSourcePage = $event"
              />
            </template>
            <view class="knowledge-actions knowledge-analysis-actions">
              <button
                v-if="analysis?.findings.length"
                class="knowledge-secondary"
                hover-class="none"
                @click="step = 'generate'"
              >
                查看画像
              </button>
              <button
                class="knowledge-primary"
                hover-class="none"
                :disabled="
                  !connected ||
                  busy ||
                  running ||
                  analysisCount < 2 ||
                  (analysisScope === 'selected' &&
                    analysisCount > knowledgeManualAnalysisLimit) ||
                  !models.some(({ value }) => value === modelId)
                "
                @click="analyze()"
              >
                {{ running ? '正在分析…' : '开始分析' }}
              </button>
            </view>
            <text
              v-if="
                analysisScope === 'selected' &&
                analysisCount > knowledgeManualAnalysisLimit
              "
              class="error-text"
              >手动选择最多
              {{ knowledgeManualAnalysisLimit }}
              份，可切到全部资料分批分析。</text
            >
          </view>
          <text v-if="analysis?.error" class="error-text" role="alert">{{
            analysis.error
          }}</text>
          <KnowledgeAnalysisProgress
            v-if="analysis"
            :analysis="analysis"
            :connected="connected"
          />
          <view
            v-if="analysis?.status === 'ready' && analysis.questions.length"
            class="knowledge-form"
          >
            <text class="knowledge-subtitle">补充问题（可跳过）</text>
            <view
              v-for="(question, index) in analysis.questions"
              :key="index"
              class="knowledge-question"
            >
              <text>{{ question }}</text>
              <AppInput
                v-model="answers[index]"
                :label="question"
                placeholder="补充你愿意分享的内容"
                :maxlength="2000"
              />
            </view>
            <button
              class="knowledge-secondary"
              hover-class="none"
              :disabled="
                !connected || busy || !answers.some((answer) => answer?.trim())
              "
              @click="analyze(true)"
            >
              提交并更新分析
            </button>
          </view>
          <template v-if="!running && analysis?.findings.length">
            <text class="knowledge-subtitle">个人信息与画像</text>
            <KnowledgeFindings
              v-if="personalFindings.length"
              :findings="personalFindings"
              :sources="analyzableSources"
              :disabled="busy || !connected"
              @link="openOriginal"
              @source="openAnalysisSource"
            />
            <text v-else class="knowledge-muted"
              >本次材料主要支持经验、项目或目标条目，可在「生成」查看完整结果。</text
            >
            <button
              class="knowledge-secondary"
              hover-class="none"
              @click="correctionOpen = !correctionOpen"
            >
              {{ correctionOpen ? '收起修正' : '修正内容' }}
            </button>
            <view v-if="correctionOpen" class="knowledge-form">
              <AppRichTextEditor
                class="knowledge-capture-editor"
                :initial-markdown="correction"
                label="画像修正"
                placeholder="指出需要调整的结论，写下你认为更准确的说法和情境。"
                :maxlength="correctionLimit"
                :disabled="busy"
                save-shortcut
                :save-disabled="
                  !connected || !correction.trim() || correctionTooLong
                "
                @change="correction = $event"
                @save="correctAnalysis"
              />
              <text v-if="correctionTooLong" class="error-text" role="alert"
                >画像修正最多 {{ correctionLimit }} 字符</text
              >
              <text class="knowledge-muted"
                >修正内容将作为自我评价保存，并发给本轮模型。</text
              >
              <button
                class="knowledge-primary"
                hover-class="none"
                :disabled="
                  !connected || busy || !correction.trim() || correctionTooLong
                "
                @click="correctAnalysis"
              >
                修正后重新分析
              </button>
            </view>
          </template>
        </template>

        <template v-if="step === 'generate'">
          <view v-if="latestPersona" class="knowledge-form persona-document">
            <view class="knowledge-heading persona-heading">
              <text class="knowledge-subtitle">persona-core.md</text>
              <button
                class="knowledge-secondary"
                hover-class="none"
                :disabled="busy || !connected"
                @click="exportPersona"
              >
                导出 persona-core.md
              </button>
            </view>
            <RichTextPreview
              v-if="publishedPersona !== undefined"
              :source="publishedPersona"
              @link="openOriginal"
            />
            <view v-else-if="personaError" class="knowledge-actions">
              <text class="error-text" role="alert">{{ personaError }}</text>
              <button
                class="knowledge-secondary"
                hover-class="none"
                :disabled="busy || !connected"
                @click="personaReload++"
              >
                重新打开
              </button>
            </view>
            <text v-else-if="connected" class="knowledge-muted" role="status">
              正在读取 persona-core.md…
            </text>
          </view>
          <KnowledgeAnalysisProgress
            v-if="running && analysis"
            :analysis="analysis"
            :connected="connected"
          />
          <text
            v-else-if="!analysis?.findings.length && !latestPersona"
            class="knowledge-muted"
            >完成分析后可在这里预览并生成 Markdown。</text
          >
          <KnowledgeFindings
            v-if="personaDraft && analysis?.status === 'ready'"
            :findings="[personaDraft]"
            :sources="analyzableSources"
            :disabled="busy || !connected"
            @link="openOriginal"
            @source="openAnalysisSource"
          />
          <view v-if="analysis?.findings.length" class="persona-result-actions">
            <text v-if="!running" class="persona-result-notice">
              {{ analysisNotice }}
            </text>
            <button
              class="knowledge-primary persona-generate"
              hover-class="none"
              :disabled="
                !connected ||
                busy ||
                analysis.status !== 'ready' ||
                !hasMultipleProfileSources(analysis.findings)
              "
              @click="generate"
            >
              {{
                analysis.status === 'generated'
                  ? '已生成 Markdown'
                  : snapshot?.personaCore
                    ? '生成画像和 persona-core.md'
                    : '生成分类 Markdown'
              }}
            </button>
          </view>
          <text
            v-if="
              analysis?.status === 'ready' &&
              analysis.findings.length &&
              !hasMultipleProfileSources(analysis.findings)
            "
            class="knowledge-muted"
          >
            此版画像仅引用了一份资料。请在「分析」中补选资料，重新分析后生成。
          </text>
          <KnowledgeFindings
            :findings="otherFindings"
            :sources="analyzableSources"
            :disabled="busy || !connected"
            @link="openOriginal"
            @source="openAnalysisSource"
          />
        </template>
        <KnowledgeProfileChat
          v-if="step !== 'import' && personalFindings.length && !running"
          ref="profileChat"
          :chat="snapshot?.profileChat"
          :disabled="busy || !connected"
          @link="openOriginal"
          @question="askProfile($event, () => profileChat?.clearQuestion())"
        />
        <text
          v-if="step === 'generate' && profileDocuments.length"
          id="knowledge-profile-document-start"
          class="knowledge-subtitle"
          >画像与每日总结</text
        >
      </template>

      <template v-if="page === 'settings' && snapshot">
        <view class="knowledge-form">
          <text class="knowledge-subtitle">优化知识库搜索</text>
          <template v-if="snapshot.searchOptimizationSupported">
            <view class="knowledge-actions">
              <TaskModelPicker
                label="搜索优化模型"
                :models="modelCatalog"
                :model="indexTermsModel"
                :effort="indexTermsEffort"
                :agent="snapshot.settings.indexTermsAgentId ?? ''"
                fallback-to-default-agent
                :loading="modelsLoading"
                :disabled="!connected"
                :saving="busy"
                @model="selectIndexTermsModel"
                @effort="saveIndexTermsSettings({ effort: $event })"
                @agent="saveIndexTermsSettings({ agentId: $event })"
                @refresh="refreshModels"
              />
              <button
                v-if="indexTermsModel"
                class="knowledge-secondary"
                hover-class="none"
                :disabled="!connected || busy"
                @click="selectIndexTermsModel('')"
              >
                清除模型
              </button>
              <button
                v-if="optimizingSearch"
                class="knowledge-secondary"
                hover-class="none"
                :disabled="!connected || busy || !searchOptimization?.jobId"
                @click="stopSearchOptimization"
              >
                停止优化
              </button>
              <button
                v-else
                class="knowledge-primary"
                hover-class="none"
                :disabled="!canOptimizeSearch"
                @click="optimizeSearch"
              >
                {{
                  searchOptimization?.status === 'cancelled' &&
                  searchOptimization.operation !== 'restore'
                    ? '继续优化'
                    : '开始优化'
                }}
              </button>
              <button
                class="knowledge-secondary"
                hover-class="none"
                :disabled="!connected || busy || searchOptimization?.status === 'running'"
                @click="restoreSearch"
              >
                恢复原始分段和关键词
              </button>
            </view>
            <text class="knowledge-muted"
              >按主题整理片段，为每段补充搜索词和常用问法。</text
            >
            <view
              v-if="searchOptimization?.status === 'running'"
              class="knowledge-backfill-progress"
            >
              <AppProgress
                v-if="searchOptimization.total"
                :label="
                  searchOptimization.operation === 'restore'
                    ? '正在恢复搜索索引'
                    : '已优化资料'
                "
                :value="
                  searchOptimization.operation === 'restore'
                    ? (searchOptimization.checked ?? 0)
                    : searchOptimization.processed
                "
                :total="searchOptimization.total"
                unit="份"
              />
              <text v-else class="knowledge-muted" role="status">
                {{ searchOptimization.operation === 'restore' ? '正在统计待恢复的资料…' : '正在统计待优化的资料…' }}
              </text>
              <text v-if="pendingSearchOptimization" class="knowledge-muted" role="status">
                还有 {{ pendingSearchOptimization }} 份待处理。
              </text>
              <text
                v-if="searchOptimization.operation !== 'restore' && searchOptimization.failed"
                class="knowledge-muted"
                role="status"
              >
                {{ searchOptimization.failed }} 份优化失败，可在本次结束后重试。
              </text>
              <text
                v-if="!connected || optimizationProgressUnavailable"
                class="knowledge-muted"
                role="status"
                >暂时无法更新进度，连接恢复后会继续同步。</text
              >
            </view>
            <text
              v-else-if="searchOptimization"
              class="knowledge-muted"
              role="status"
            >
              {{ optimizationResult || (searchOptimization.operation === 'restore' ? '已停止恢复' : '已停止优化') }}
            </text>
          </template>
          <text v-else class="knowledge-muted">更新电脑端后可使用搜索优化。</text>
          <text class="knowledge-subtitle">每日记录与总结</text>
          <view class="knowledge-switch-row">
            <text>每天记录 Soul 进展</text>
            <AppSwitch
              v-model="settings.dailyRecordSoul"
              label="每天记录 Soul 进展"
              :disabled="busy"
            />
          </view>
          <text class="knowledge-muted"
            >在设定时间将本机已启用智能体的当天进展存入资料库，可手动纳入模型总结。</text
          >
          <view class="knowledge-switch-row">
            <text>每天自动总结已纳入的资料</text>
            <AppSwitch
              v-model="settings.dailyEnabled"
              label="每天自动总结已纳入的资料"
              :disabled="busy"
            />
          </view>
          <text class="knowledge-label">总结时间（电脑本地时间）</text>
          <AppDateTimePicker
            v-model="settings.dailyTime"
            class="knowledge-summary-time"
            mode="time"
            label="总结时间"
            :disabled="busy"
          />
          <text v-if="settings.dailyEnabled" class="knowledge-label"
            >总结模型</text
          >
          <AppSelect
            v-if="settings.dailyEnabled && models.length"
            v-model="settings.modelId"
            class="knowledge-model-select"
            label="总结模型"
            :options="models"
            :disabled="busy"
          />
          <text
            v-else-if="settings.dailyEnabled && modelsLoading"
            class="knowledge-muted"
            role="status"
            >正在读取可用模型…</text
          >
          <button
            v-else-if="settings.dailyEnabled"
            class="knowledge-secondary"
            hover-class="none"
            :disabled="!connected"
            @click="emit('models')"
          >
            配置 API 模型接入
          </button>
          <text class="knowledge-muted"
            >电脑代理运行时，将当天标记「纳入该日自动总结」的资料发送给总结模型。每天生成一份
            Markdown。</text
          >
          <text v-if="snapshot.dailyStatus" class="knowledge-muted"
            >{{ snapshot.dailyStatus.date }} ·
            {{ snapshot.dailyStatus.message }}</text
          >
          <button
            class="knowledge-primary"
            hover-class="none"
            :disabled="
              !connected ||
              busy ||
              !settings.dailyTime ||
              (settings.dailyEnabled && !settings.modelId)
            "
            @click="saveSettings"
          >
            保存设置
          </button>
        </view>
      </template>

      <AppSegmentedControl
        v-if="notePage"
        :model-value="activeNoteCategory"
        :options="noteFilters"
        label="笔记分类"
        @update:model-value="selectNoteCategory"
      />
      <view
        v-if="notePage"
        class="knowledge-notes-layout"
        :class="{ 'has-note-sections': visibleNoteSections.length }"
      >
        <view
          v-if="visibleNoteSections.length"
          class="knowledge-note-categories"
          role="group"
          aria-label="自定义分类"
        >
          <button
            class="knowledge-note-category text-button"
            :class="{ 'workspace-surface-control': !noteSection }"
            hover-class="none"
            role="button"
            tabindex="0"
            :aria-pressed="!noteSection"
            @click="noteSection = ''"
            @keydown.enter.prevent="noteSection = ''"
            @keydown.space.prevent="noteSection = ''"
          >
            <text>全部分类</text>
          </button>
          <view class="knowledge-note-sections">
            <view
              v-for="section in visibleNoteSections"
              :key="section"
              class="knowledge-note-section-row"
            >
              <AppInput
                v-if="editingNoteSection === section"
                v-model="noteSectionDraft"
                class="knowledge-note-section-input"
                autofocus
                label="分类名称"
                placeholder="分类名称"
                :maxlength="100"
                :disabled="savingNoteSection"
                @blur="saveNoteSection"
                @confirm="saveNoteSection"
                @keydown.esc.stop.prevent="cancelNoteSectionEdit"
              />
              <template v-else>
                <button
                  class="knowledge-note-category knowledge-note-section-name text-button"
                  :class="{
                    'workspace-surface-control': noteSection === section,
                  }"
                  hover-class="none"
                  role="button"
                  tabindex="0"
                  :aria-pressed="noteSection === section"
                  @click="noteSection = section"
                  @keydown.enter.prevent="noteSection = section"
                  @keydown.space.prevent="noteSection = section"
                >
                  <text>{{ section }}</text>
                </button>
                <button
                  class="knowledge-note-section-edit icon-button"
                  hover-class="none"
                  role="button"
                  tabindex="0"
                  :aria-label="'编辑分类：' + section"
                  :disabled="busy || !connected || savingNoteSection"
                  @click="editNoteSection(section)"
                  @keydown.enter.prevent="editNoteSection(section)"
                  @keydown.space.prevent="editNoteSection(section)"
                >
                  <AppIcon name="edit" :size="14" svg />
                </button>
              </template>
            </view>
            <text
              v-if="noteSectionError"
              class="error-text knowledge-note-section-error"
              role="alert"
              >{{ noteSectionError }}</text
            >
          </view>
        </view>
        <view class="knowledge-note-list" role="region" aria-label="条目列表">
          <view class="knowledge-actions knowledge-note-toggle">
            <AppInput
              v-model="noteQuery"
              class="knowledge-note-search"
              label="搜索笔记标题"
              placeholder="搜索笔记标题"
              :maxlength="160"
            >
              <template v-if="noteQuery" #suffix>
                <button
                  class="icon-button knowledge-note-search-clear"
                  hover-class="none"
                  aria-label="清空笔记搜索"
                  @click="noteQuery = ''"
                >
                  <AppIcon name="close" :size="14" />
                </button>
              </template>
            </AppInput>
            <button
              class="knowledge-secondary"
              hover-class="none"
              :disabled="busy || !connected || savingNoteSection"
              @click="newNote"
            >
              <AppIcon name="plus" :size="14" />新增条目
            </button>
            <button
              class="knowledge-secondary knowledge-delete"
              hover-class="none"
              :disabled="
                busy || !connected || savingNoteSection || !filteredNotes.length
              "
              @click="deleteDocument()"
            >
              {{ noteSearchTerm ? '删除搜索结果' : '删除全部' }}
            </button>
          </view>
          <AppEmptyState
            v-if="notesEmpty"
            :message="noteSearchTerm ? '没有匹配的笔记' : '暂无条目'"
          />
          <AppScrollView
            v-if="filteredNotes.length"
            ref="noteListScroll"
            class="knowledge-list-scroll"
            scroll-y
          >
            <KnowledgeDocumentRows
              :documents="visibleNotes"
              can-delete
              :disabled="!connected || busy || savingNoteSection"
              @preview="openPreview('document', $event)"
              @remove="deleteDocument"
            />
          </AppScrollView>
          <AppPagination
            :page="noteListPage"
            :page-count="noteListPageCount"
            :disabled="busy || !connected || savingNoteSection"
            @change="noteListPage = $event"
          />
        </view>
      </view>
      <template v-if="page === 'profile' && step === 'generate'">
        <KnowledgeDocumentRows
          v-if="profileDocuments.length"
          :documents="visibleProfileDocuments"
          :disabled="!connected || busy"
          @preview="openPreview('document', $event)"
        />
        <AppPagination
          :page="profileDocumentPage"
          :page-count="profileDocumentPageCount"
          :disabled="busy || !connected"
          @change="changeProfileDocumentPage"
        />
      </template>
      <template v-if="page === 'profile'" #aside>
        <KnowledgeProfileRadar
          :analysis="analysis"
          :sources="analyzableSources"
          :disabled="busy || !connected"
          @link="openOriginal"
          @source="openAnalysisSource"
        />
      </template>
    </KnowledgePageLayout>
  </AppScrollView>
  <KnowledgeCreateDialog
    v-if="importOpen && (page === 'overview' || page === 'sources')"
    :initial-type="page === 'sources' ? importCategory : undefined"
    :busy="busy"
    :connected="connected"
    :growth="snapshot?.growthRecords"
    :persona="snapshot?.personaCore"
    :progress="importProgress"
    :source-images="snapshot?.sourceImages"
    :chat-folder-available="chatFolderAvailable"
    :chat-folder-running="chatFolderAnalysis?.status === 'running'"
    :error="error"
    @save="saveSource"
    @close="importOpen = false"
    @link="openOriginal"
    @chat-folder="chooseChatFolder"
  />
  <KnowledgePreview
    v-if="visiblePreview"
    :preview="visiblePreview"
    :chapters="previewChapters"
    :loading="!!previewRead && !previewRead.error && !switchingPreview"
    :switching="switchingPreview"
    :load-error="previewRead?.error"
    :sections="noteSections"
    :sources="sourceList"
    :current-source="currentSource"
    :preview-only="page === 'overview'"
    :editing-source="editingSource"
    :note-page="
      notePage &&
      !visiblePreview.sourceId &&
      (!visiblePreview.documentId ||
        previewNotes.some(({ id }) => id === visiblePreview?.documentId))
    "
    :daily-available="page === 'sources'"
    :busy="busy"
    :connected="connected"
    :growth="snapshot?.growthRecords"
    :persona="snapshot?.personaCore"
    :native-open="snapshot?.nativeOpen"
    :article-attachments="snapshot?.articleAttachments"
    :article-attachment-editing="snapshot?.articleAttachmentEditing"
    :source-images="snapshot?.sourceImages"
    :error="error"
    :notice="notice"
    :preferred-format-model="modelId || snapshot?.settings.modelId || ''"
    :persist-note="saveNote"
    @editing="editingSource = $event"
    @close="closePreview"
    @retry="retryPreview"
    @chapter="openChapter"
    @save-edit="saveSourceEdit"
    @delete-source="deleteSource"
    @source="openPreview('source', $event)"
    @citation="openCitation"
    @original="openOriginal"
    @file="openFile"
    @native="openNativeFile"
    @folder-file="openFolderFile"
    @daily="setSourceDaily"
    @reflection="saveReflection"
  />
  <KnowledgeChatFolderDialog
    v-if="chatFolder"
    :directory="chatFolder.path"
    :initial-speaker="chatFolder.selfSpeaker"
    :models="models"
    :preferred-model="modelId || snapshot?.settings.modelId || ''"
    :loading-models="modelsLoading"
    :busy="busy"
    :connected="connected"
    :error="error"
    @close="chatFolder = undefined"
    @analyze="analyzeChatFolder"
  />
</template>
