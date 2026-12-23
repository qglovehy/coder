import { computed, ref, watch, type Ref } from 'vue'
import { resolveModelSettings } from '@/services/modelSettings'
import { taskPickerModels } from '@/services/taskModelPicker'
import { transport } from '@/services/transport'
import { usePreferencesStore } from '@/store/preferences'
import {
  canAnalyzeKnowledgeSource,
  isKnowledgeProfileCategory,
  knowledgeAnalysisNotes,
  knowledgeEntryCategories,
  type KnowledgeAnalysisSource,
  knowledgeSourceCategoryLabel,
  knowledgeSourceTypes,
  type KnowledgeSnapshot,
} from '@coder/protocol/personalKnowledge'
import type { usePersonalKnowledge } from './usePersonalKnowledge'

/** 显示并搜索笔记分类或资料来源。
 * @param source 当前可选材料。
 */
export function analysisSourceLabel(source: KnowledgeAnalysisSource) {
  return source.noteCategory
    ? '笔记与复盘 · ' + knowledgeEntryCategories[source.noteCategory]
    : knowledgeSourceCategoryLabel(source.type)
}

/** Own the profile draft, material selection and model operations across page changes.
 * @param workspace Shared library snapshot, model catalog and guarded requests.
 * @param notice Feedback displayed by the knowledge page.
 */
export function useKnowledgeAnalysis(
  workspace: Pick<
    ReturnType<typeof usePersonalKnowledge>,
    'snapshot' | 'sourceList' | 'modelCatalog' | 'perform' | 'refresh'
  >,
  notice: Ref<string>,
) {
  const { snapshot, sourceList, modelCatalog, perform, refresh } = workspace
  const preferences = usePreferencesStore()
  const selected = ref<string[]>([])
  const analysisScope = ref('all')
  const analysisScopes = [
    { value: 'all', label: '全部资料' },
    { value: 'selected', label: '手动选择' },
  ]
  const analysisQuery = ref('')
  const answers = ref<string[]>([])
  const correctionOpen = ref(false)
  const correction = ref('')
  const analysis = computed(() => snapshot.value?.analysis)
  const running = computed(() => analysis.value?.status === 'running')
  const personalFindings = computed(() =>
    (analysis.value?.findings ?? []).filter(({ category }) =>
      isKnowledgeProfileCategory(category),
    ),
  )
  const analysisModels = computed(() => taskPickerModels(modelCatalog.value))
  const savedSelection = computed(
    () => preferences.knowledgeAnalysisSelections[preferences.agentUrl],
  )
  const modelId = computed(
    () =>
      savedSelection.value?.modelId ||
      analysis.value?.modelId ||
      modelCatalog.value.find(
        ({ id }) => id === snapshot.value?.settings?.modelId,
      )?.id ||
      modelCatalog.value[0]?.id ||
      '',
  )
  const selectedModel = computed(() =>
    analysisModels.value.find(({ id }) => id === modelId.value),
  )
  const modelEffort = computed({
    get: () => {
      const effort = savedSelection.value?.modelId
        ? savedSelection.value.effort
        : analysis.value?.effort

      return selectedModel.value
        ? resolveModelSettings(
            analysisModels.value,
            modelId.value,
            effort || selectedModel.value.defaultEffort,
            false,
          ).effort
        : effort || ''
    },
    set: (effort: string) => {
      if (selectedModel.value?.efforts.includes(effort)) {
        preferences.setKnowledgeAnalysisSelection({
          modelId: modelId.value,
          effort,
        })
      }
    },
  })
  const modelAgent = computed({
    get: () => savedSelection.value?.agentId ?? analysis.value?.agentId ?? '',
    set: (agentId: string) =>
      preferences.setKnowledgeAnalysisSelection({ agentId }),
  })
  const analysisNotes = computed(() =>
    knowledgeAnalysisNotes(snapshot.value?.documents ?? []),
  )
  const analyzableSources = computed<KnowledgeAnalysisSource[]>(() => [
    ...sourceList.value.filter(canAnalyzeKnowledgeSource),
    ...analysisNotes.value,
  ])
  const analysisNoteCount = computed(() =>
    analysisScope.value === 'all'
      ? analysisNotes.value.length
      : analysisNotes.value.filter(({ id }) => selected.value.includes(id))
          .length,
  )
  const analysisSources = computed(() =>
    analyzableSources.value.filter((source) =>
      (
        source.title +
        ' ' +
        analysisSourceLabel(source) +
        ' ' +
        (source.noteCategory ? '' : knowledgeSourceTypes[source.type])
      )
        .toLowerCase()
        .includes(analysisQuery.value.trim().toLowerCase()),
    ),
  )
  const analysisCount = computed(() =>
    analysisScope.value === 'all'
      ? analyzableSources.value.length
      : selected.value.length,
  )
  const allAnalysisVisibleSelected = computed(() =>
    analysisSources.value.every(({ id }) => selected.value.includes(id)),
  )

  watch(
    analyzableSources,
    (materials) => {
      const available = new Set(materials.map(({ id }) => id))

      selected.value = selected.value.filter((id) => available.has(id))
    },
    { flush: 'post' },
  )

  /** Select an analysis model and use its default supported reasoning level.
   * @param id Selected knowledge model identifier.
   */
  function selectAnalysisModel(id: string) {
    preferences.setKnowledgeAnalysisSelection({
      modelId: id,
      effort: id === modelId.value ? modelEffort.value : '',
    })
  }

  watch(
    () => analysis.value?.id,
    () => {
      answers.value = []

      if (analysis.value) {
        selected.value = [...analysis.value.sourceIds]

        analysisScope.value = analysis.value.allSources ? 'all' : 'selected'
      }
    },
  )

  /** Toggle one selected source for the next analysis.
   * @param id Source identifier.
   */
  function toggleSource(id: string) {
    selected.value = selected.value.includes(id)
      ? selected.value.filter((value) => value !== id)
      : [...selected.value, id]
  }

  /** 勾选当前筛选结果，保留已选的其他资料。 */
  function selectVisibleAnalysisSources() {
    selected.value = [
      ...new Set([
        ...selected.value,
        ...analysisSources.value.map(({ id }) => id),
      ]),
    ]
  }

  /** Include a saved source in the manual selection; existing selections remain checked.
   * @param id Saved source identifier.
   */
  function includeSource(id: string) {
    if (!selected.value.includes(id)) {
      selected.value.push(id)
    }
  }

  /** Drop a deleted source from the pending analysis selection.
   * @param id Deleted source identifier.
   */
  function removeSource(id: string) {
    selected.value = selected.value.filter((value) => value !== id)
  }

  /** Send a new analysis job or a follow-up answer job to the computer.
   * @param followup Whether to use answers for the active draft.
   */
  async function analyze(followup = false) {
    const draft = analysis.value
    const effort = modelEffort.value ? { effort: modelEffort.value } : {}
    const payload = followup
      ? {
          id: draft?.id,
          answers: draft?.questions.map(
            (_, index) => answers.value[index] ?? '',
          ),
          ...(modelId.value === draft?.modelId ? effort : {}),
        }
      : {
          ...(analysisScope.value === 'all'
            ? { allSources: true }
            : { sourceIds: selected.value }),
          modelId: modelId.value,
          agentId: modelAgent.value,
          ...effort,
        }

    await perform(async () => {
      await transport.request(
        followup ? 'knowledge.answer' : 'knowledge.analyze',
        payload,
      )

      await refresh()
    })
  }

  /** Save the user's corrections as evidence and analyze the same materials again. */
  async function correctAnalysis() {
    await perform(async () => {
      await transport.request('knowledge.correct', {
        id: analysis.value?.id,
        ...(modelId.value === analysis.value?.modelId && modelEffort.value
          ? { effort: modelEffort.value }
          : {}),
        correction: correction.value,
        format: 'markdown',
      })

      correction.value = ''

      correctionOpen.value = false

      await refresh()
    })
  }

  /** Send a question to the currently displayed profile version.
   * @param question User's question about or for their profile.
   * @param clearQuestion Reset the field after the agent accepts the question.
   */
  async function askProfile(question: string, clearQuestion: () => void) {
    await perform(async () => {
      await transport.request('knowledge.askProfile', {
        id: analysis.value?.id,
        question,
      })

      clearQuestion()

      await refresh()
    })
  }

  /** Publish all available report sections as categorized Markdown. */
  async function generate() {
    await perform(async () => {
      snapshot.value = await transport.request<KnowledgeSnapshot>(
        'knowledge.generate',
        { id: analysis.value?.id },
      )

      notice.value = snapshot.value?.personaCore
        ? '已生成画像和 persona-core.md'
        : '已生成分类 Markdown'
    })
  }

  return {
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
  }
}
