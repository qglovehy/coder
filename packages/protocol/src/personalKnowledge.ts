export const knowledgePersonaSourceTypes = {
  personaBackground: '本人背景与能力边界',
  decisionPrinciples: '判断原则与取舍',
  personalPreferences: '偏好、红线与表达风格',
  workProducts: '工作产出',
  decisionCases: '过往判断案例',
  workflows: '个人习惯与工作流',
  learningRecords: '学习记录',
  projectHistory: '项目历史',
  interestNotes: '兴趣与观点',
} as const

export const knowledgeSourceTypes = {
  ...knowledgePersonaSourceTypes,
  experience: '经验总结',
  video: '视频',
  film: '电影',
  series: '电视剧',
  conversation: '微信、聊天或访谈',
  chatTurn: '会话内容',
  document: '文档资料',
  cloud: '网盘资料',
  onlineDoc: '在线 Docs',
  publication: 'CSDN 或其他公开文章',
  journal: '日记与复盘',
  anecdote: '生活小事',
  feedback: '他人评价',
  selfAssessment: '自我评价',
  work: '工作内容与日报',
  goal: '目标与计划',
  soul: 'Soul 记忆',
  questionnaire: '人格倾向自评',
  other: '其他',
} as const

export const knowledgePersonaCategory = 'persona-core'

export const knowledgeEntryCategories = {
  knowledge: '知识与经验',
  work: '项目与经历',
  goals: '目标与复盘',
  annualReview: '年终总结',
} as const

export type KnowledgeEntryCategory = keyof typeof knowledgeEntryCategories

export const knowledgeCategories = {
  [knowledgePersonaCategory]: '思考与决策指南',
  nextSteps: '下一步行动',
  careerPlan: '职业规划',
  lifePlan: '生活规划',
  strengths: '优势与短板',
  basics: '个人基本信息',
  personality: '性格与价值观',
  reasoning: '学习、推理与问题解决',
  communication: '沟通与情绪处理',
  work: '工作与项目经历',
  knowledge: '知识与可复用经验',
  goals: knowledgeEntryCategories.goals,
  annualReview: knowledgeEntryCategories.annualReview,
} as const

export type KnowledgeSourceType = keyof typeof knowledgeSourceTypes
export type KnowledgeCategory = keyof typeof knowledgeCategories

/** 将历史剧集记录归到影视分类，保留原始资料类型。
 * @param type 持久化的资料类型。
 */
export function knowledgeSourceCategory(type: KnowledgeSourceType) {
  return type === 'series' ? 'film' : type
}

/** 返回筛选列表和会话范围共用的分类名称。
 * @param type 持久化的资料类型。
 */
export function knowledgeSourceCategoryLabel(type: KnowledgeSourceType) {
  const category = knowledgeSourceCategory(type)

  return category === 'film' ? '影视' : knowledgeSourceTypes[category]
}

/** 分类 ID 沿用现有资料库和笔记，排除由会话自动登记的资料类型。 */
export const knowledgeSourceCategoriesForCapture = (
  Object.keys(knowledgeSourceTypes) as KnowledgeSourceType[]
)
  .filter(
    (type) => type !== 'chatTurn' && type === knowledgeSourceCategory(type),
  )
  .map((type) => 'source:' + type)

/** 显示分析结果的归档位置。
 * @param destination 功能清单中已校验的归档分类 ID。
 */
export function knowledgeCaptureLocation(destination: string) {
  if (isKnowledgeEntryCategory(destination)) {
    return '笔记 / ' + knowledgeEntryCategories[destination]
  }

  return (
    '资料库 / ' +
    knowledgeSourceCategoryLabel(destination.slice(7) as KnowledgeSourceType)
  )
}

/** 从素材自动提取短标题，手填标题由表单直接保存。
 * @param value 自动标题的候选文字。
 */
export function compactKnowledgeTitle(value: string) {
  const line = value
    .trim()
    .split(new RegExp('\\r?\\n'), 1)[0]
    .replace(new RegExp('\\s+', 'g'), ' ')
  const characters = Array.from(line)

  return characters.length > 36 ? characters.slice(0, 35).join('') + '…' : line
}

/** 判断结果是否属于个人画像，而不是资料整理条目。
 * @param category 分析结果的类别。
 */
export function isKnowledgeProfileCategory(category: KnowledgeCategory) {
  return !isKnowledgeEntryCategory(category)
}

/** Check whether a category supports managing individual entries.
 * @param category Knowledge page or document category.
 */
export function isKnowledgeEntryCategory(
  category: unknown,
): category is KnowledgeEntryCategory {
  return (
    typeof category === 'string' &&
    Object.prototype.hasOwnProperty.call(knowledgeEntryCategories, category)
  )
}

export interface KnowledgeSource {
  id: string
  chatTurn?: { threadId: string; turnId: string }
  selfSpeaker?: string
  title: string
  type: KnowledgeSourceType
  date: string
  reflectionRoot?: string
  daily: boolean
  bytes: number
  format?: 'markdown'
  url?: string
  file?: KnowledgeOriginalFile
  images?: KnowledgeNoteImage[]
  folder?: { path: string }
}

/** 判断是否为可用作品信息进行画像分析的资料类型。
 * @param type 已保存的资料类型。
 */
export function isKnowledgeMedia(type: KnowledgeSourceType) {
  return type === 'video' || type === 'film' || type === 'series'
}

/** 判断资料有正文，或至少有可供判断偏好的作品记录。
 * @param source 资料类型、标题和正文大小。
 */
export function canAnalyzeKnowledgeSource(
  source: Pick<KnowledgeSource, 'type' | 'title' | 'bytes'>,
) {
  return (
    source.bytes > 0 ||
    (isKnowledgeMedia(source.type) && Boolean(source.title.trim()))
  )
}

export interface KnowledgeOriginalFile {
  name: string
  size: number
}

export interface KnowledgeModel {
  id: string
  label: string
  local?: boolean
  efforts?: string[]
  defaultEffort?: string
}

export interface KnowledgeSegmentationSettings {
  segmentModelId?: string
  segmentEffort?: string
  segmentAgentId?: string
}

export interface KnowledgeSettings extends KnowledgeSegmentationSettings {
  indexTermsModelId?: string
  indexTermsEffort?: string
  indexTermsAgentId?: string
  searchOriginalSegments?: true
  dailyRecordSoul: boolean
  dailyEnabled: boolean
  dailyTime: string
  modelId: string
}

export const defaultKnowledgeSettings: Readonly<KnowledgeSettings> = {
  dailyRecordSoul: false,
  dailyEnabled: false,
  dailyTime: '21:00',
  modelId: '',
}

export interface KnowledgeFinding {
  category: KnowledgeCategory
  markdown: string
  sources: string[]
}

/** Check whether the report cites more than one distinct source.
 * @param findings Findings included in the profile report.
 */
export function hasMultipleProfileSources(findings: KnowledgeFinding[]) {
  return new Set(findings.flatMap((finding) => finding.sources)).size >= 2
}

export interface KnowledgeAnalysis {
  id: string
  sourceIds: string[]
  allSources?: true
  reviewed?: number
  /** 由电脑端计时，刷新页面或切换设备后沿用同一轮耗时。 */
  elapsedMs?: number
  progress?: KnowledgeAnalysisProgress
  modelId: string
  effort?: string
  agentId?: string
  status: 'running' | 'ready' | 'failed' | 'generated'
  stage?: 'model' | 'validation' | 'complete'
  questions: string[]
  findings: KnowledgeFinding[]
  error?: string
}

export interface KnowledgeAnalysisProgress {
  phase: 'preparing' | 'answers' | 'reading' | 'merging' | 'final'
  batch?: number
  remaining?: number
  waitingMs?: number
  retry?: 'output' | 'context'
}

export interface KnowledgeNoteImage {
  generatedBy?: string
  id: string
  name: string
  mime: string
  size: number
}

export interface KnowledgeDocument {
  /** 可用于画像的笔记原文字节数，旧代理和自动生成的报告不提供。 */
  analysisBytes?: number
  section?: string
  id: string
  title: string
  category: KnowledgeCategory | 'daily'
  date: string
}

export type KnowledgeAnalysisSource = KnowledgeSource & {
  noteCategory?: KnowledgeEntryCategory
}

/** 将可供分析的笔记映射为画像材料，保留原文档 ID 以便回查。
 * @param documents 电脑端返回的知识库文档索引。
 */
export function knowledgeAnalysisNotes(documents: KnowledgeDocument[]) {
  const notes: KnowledgeAnalysisSource[] = []

  for (const { id, title, category, date, analysisBytes } of documents) {
    if (analysisBytes && isKnowledgeEntryCategory(category)) {
      notes.push({
        id,
        title,
        date,
        noteCategory: category,
        bytes: analysisBytes,
        type: 'journal',
        format: 'markdown',
        daily: false,
      })
    }
  }

  return notes
}

export interface KnowledgeCitation {
  id: string
  kind: 'source' | 'document' | 'folderFile'
  origin?: 'soul'
  path?: string
  title: string
  date: string
  number: number
  excerpt?: string
}

export interface KnowledgeProfileChat {
  messages: { role: 'user' | 'assistant'; text: string }[]
  running: boolean
  error?: string
}

export interface KnowledgeSearchPage {
  entries: {
    id: string
    kind: 'source' | 'document'
    title: string
    date: string
  }[]
  next: number | null
}

/** All includes newly registered modules; an empty list disables retrieval. */
export type ConversationKnowledgeScope = 'all' | string[]
export const defaultConversationKnowledgeScope: string[] = []
export const turnKnowledgeScopeCapability = 'turn.knowledgeScope'

export interface ConversationKnowledgeModule {
  id: string
  title: string
  group: 'sources' | 'notes' | 'profile'
  parentId?: string
}

export interface KnowledgeSnapshot {
  personaCore?: true
  growthRecords?: true
  librarySearchVersion?: 1
  sources: KnowledgeSource[]
  models: KnowledgeModel[]
  settings: KnowledgeSettings
  analysis: KnowledgeAnalysis | null
  profileChat: KnowledgeProfileChat | null
  documents: KnowledgeDocument[]
  dailyStatus: { date: string; message: string } | null
  storageLow?: boolean
  nativeOpen?: boolean
  articleAttachments?: boolean
  articleAttachmentEditing?: boolean
  organizedSources?: true
  desktopExport?: boolean
  backupDownload?: boolean
  sourceImages?: boolean
  sourceCategoryEditing?: boolean
  backupImport?: boolean
  chatFolderAnalysis?: KnowledgeChatFolderAnalysis | null
  indexTermsExtraction?: boolean
  indexTermsBackfill?: KnowledgeIndexTermsBackfill
  searchOptimizationSupported?: true
  searchOptimization?: KnowledgeIndexTermsBackfill
}

export interface KnowledgeIndexTermsBackfill {
  jobId?: string
  operation?: 'restore'
  status: 'running' | 'completed' | 'failed' | 'cancelled'
  /** Materials successfully updated, including results saved by earlier optimization jobs. */
  processed: number
  /** Materials attempted or already optimized, including failures and empty results. */
  checked?: number
  /** Number of materials whose extraction failed in this run. */
  failed?: number
  /** Materials covered by the job, once the index has finished preparing them. */
  total?: number
}

export type KnowledgeBackupExport = KnowledgeOriginalFile & { id: string }

export type KnowledgeBackupRestore = {
  previousBackup?: string
  previousBackupDirectory?: string
  detachedFolders: number
}

export type KnowledgeChatFolderAnalysis =
  | { status: 'running'; completed: number; total: number }
  | { status: 'ready'; sourceId: string; files: number }
  | { status: 'failed'; error: string }

export const knowledgeChatFolderMaxBytes = 1024 * 1024
export const knowledgeFileBytes = 100_000
export const knowledgeNoteMaxLength = 16_000
export const knowledgeManualAnalysisLimit = 30
export const knowledgeImportWarningBytes = 1024 ** 3
export const knowledgeOriginalMaxBytes = 100 * 1024 * 1024
export const knowledgeTransferBytes = 192 * 1024

export interface KnowledgeFolderListing {
  path: string
  entries: { name: string; path: string; directory: boolean }[]
  next: number | null
}
