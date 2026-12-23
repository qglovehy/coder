import assert from 'node:assert/strict'
import test from 'node:test'
import { computed, createSSRApp, effectScope, nextTick, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { KnowledgeSnapshot } from '@coder/protocol/personalKnowledge'
import { transport } from '../src/services/transport'
import { persistPreferences } from '../src/plugins/persist'
import { usePreferencesStore } from '../src/store/preferences'
import { storeStorage } from '../src/store/storage'
import { useKnowledgeAnalysis } from '../src/pages/workspace/components/knowledge/useKnowledgeAnalysis'

test('画像模型、推理强度和智能体在重新打开后优先使用已保存的选择', async (context) => {
  const storage = new Map<string, string>()

  context.mock.method(
    storeStorage,
    'read',
    (key: string) => storage.get(key) ?? '',
  )

  context.mock.method(storeStorage, 'write', (key: string, value: string) => {
    storage.set(key, value)
  })

  const request = context.mock.method(transport, 'request', async () => ({}))
  const snapshot = ref<KnowledgeSnapshot>()
  const modelCatalog = ref<KnowledgeSnapshot['models']>([])
  const workspace = {
    snapshot,
    sourceList: computed(() => []),
    modelCatalog,
    perform: async (task: () => Promise<unknown>) => {
      await task()
    },
    refresh: async () => {},
  }
  const address = 'ws://analysis.example.com:8787'
  const otherAddress = 'ws://other.example.com:8787'

  /** 载入指定连接下的知识分析状态。
   * @param agentUrl 测试使用的代理连接地址。
   */
  function openAnalysis(agentUrl?: string) {
    const pinia = createPinia().use(persistPreferences)

    createSSRApp({}).use(pinia)
    const preferences = usePreferencesStore(pinia)

    if (agentUrl) {
      preferences.agentUrl = agentUrl
    }
    const scope = effectScope()

    context.after(() => scope.stop())

    return {
      analysis: scope.run(() => useKnowledgeAnalysis(workspace, ref('')))!,
      close: () => scope.stop(),
    }
  }

  const original = openAnalysis(address)

  modelCatalog.value = [
    { id: 'local', label: '本地模型' },
    {
      id: 'cli:codex:profile',
      label: '画像模型',
      defaultEffort: 'medium',
      efforts: ['medium', 'xhigh'],
    },
  ]

  await nextTick()

  original.analysis.selectAnalysisModel('cli:codex:profile')

  await nextTick()

  original.analysis.modelEffort.value = 'xhigh'

  original.analysis.modelAgent.value = 'profile-agent'

  original.close()

  const catalog = modelCatalog.value

  modelCatalog.value = []
  const restored = openAnalysis().analysis

  snapshot.value = {
    analysis: {
      id: 'previous',
      modelId: 'local',
      agentId: 'previous-agent',
      sourceIds: ['source'],
      questions: [],
      allSources: true,
    },
  } as unknown as KnowledgeSnapshot

  await nextTick()

  assert.equal(restored.modelId.value, 'cli:codex:profile')

  modelCatalog.value = catalog

  await nextTick()

  assert.equal(restored.modelId.value, 'cli:codex:profile')

  assert.equal(restored.modelAgent.value, 'profile-agent')

  assert.equal(restored.modelEffort.value, 'xhigh')

  await restored.analyze()

  assert.deepEqual(request.mock.calls[0].arguments, [
    'knowledge.analyze',
    {
      allSources: true,
      modelId: 'cli:codex:profile',
      agentId: 'profile-agent',
      effort: 'xhigh',
    },
  ])

  restored.modelAgent.value = ''

  assert.equal(openAnalysis().analysis.modelAgent.value, '')
  const isolated = openAnalysis(otherAddress).analysis

  assert.equal(isolated.modelId.value, 'local')

  assert.equal(isolated.modelAgent.value, 'previous-agent')

  assert.equal(
    openAnalysis(address).analysis.modelId.value,
    'cli:codex:profile',
  )
})

test('M4 画像首次用中档，刷新保留用户选择并传给分析请求', async (context) => {
  setActivePinia(createPinia())
  const request = context.mock.method(transport, 'request', async () => ({}))
  const snapshot = ref({
    sources: [],
    documents: [],
    models: [],
    settings: {},
  } as unknown as KnowledgeSnapshot)
  const modelCatalog = computed(() => snapshot.value.models)
  const analysis = useKnowledgeAnalysis(
    {
      snapshot,
      sourceList: computed(() => []),
      modelCatalog,
      perform: async (task) => {
        await task()
      },
      refresh: async () => {},
    },
    ref(''),
  )

  snapshot.value.models = [
    {
      id: 'api-m4',
      label: 'MiniMaxM4 · MiniMax-M4',
      defaultEffort: 'medium',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    },
  ]

  await nextTick()

  assert.equal(analysis.modelEffort.value, 'medium')

  analysis.modelEffort.value = 'xhigh'

  snapshot.value.models = [...snapshot.value.models]

  await nextTick()

  await analysis.analyze()

  assert.equal(request.mock.calls[0].arguments[1].effort, 'xhigh')
})

test('画像统计笔记，按分类筛选并手动提交，删除后同步取消勾选', async (context) => {
  setActivePinia(createPinia())
  const request = context.mock.method(transport, 'request', async () => ({}))
  const snapshot = ref({
    sources: [{ id: 'source', title: '资料', type: 'other', bytes: 5 }],
    documents: [
      {
        id: 'a/goals',
        title: '季度总结',
        category: 'goals',
        analysisBytes: 55,
      },
      { id: 'b/work', title: '项目记录', category: 'work', analysisBytes: 45 },
      { id: 'c/work', title: '自动报告', category: 'work' },
      { id: 'd/daily', title: '每日总结', category: 'daily' },
    ],
  } as KnowledgeSnapshot)
  const analysis = useKnowledgeAnalysis(
    {
      snapshot,
      sourceList: computed(() => snapshot.value.sources),
      modelCatalog: computed(() => []),
      perform: async (task) => {
        await task()
      },
      refresh: async () => {},
    },
    ref(''),
  )

  assert.equal(analysis.analysisCount.value, 3)

  assert.equal(analysis.analysisNoteCount.value, 2)

  analysis.analysisScope.value = 'selected'

  analysis.analysisQuery.value = '目标与复盘'

  analysis.selectVisibleAnalysisSources()

  analysis.toggleSource('source')

  assert.equal(analysis.analysisNoteCount.value, 1)

  await analysis.analyze()

  assert.deepEqual(request.mock.calls[0].arguments[1].sourceIds, [
    'a/goals',
    'source',
  ])

  snapshot.value.documents.shift()

  await nextTick()

  assert.deepEqual(analysis.selected.value, ['source'])
})
