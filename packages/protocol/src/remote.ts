import type { CliProvider } from './apiConnections'
import type { ConversationKnowledgeScope } from './personalKnowledge'

export interface RemoteProject {
  id: string
  name: string
  path?: string
  runningThreadIds?: string[]
  runningProgress?: RemoteConversationProgress[]
}

export interface RemoteConversationProgress {
  threadId: string
  projectId: string
  title: string
  text: string
  updatedAt: number
}

/** CLI 的登录状态，仅公开授权地址和设备码，不传输账号凭据。 */
export interface RemoteCliAuthentication {
  state: 'authenticated' | 'required' | 'pending' | 'preparing' | 'unavailable'
  loginTarget?: 'computer' | 'browser'
  authorizationUrl?: string
  userCode?: string
  pollIntervalMs?: number
  message?: string
  installRequired?: boolean
  loginDisabled?: boolean
  authorizationCodeRequired?: boolean
  authorizationCallbackRequired?: boolean
}

/** 电脑获取的静态网页正文；不包含浏览器登录信息或可执行 HTML。 */
export interface RemoteWebPage {
  url: string
  title: string
  text: string
  truncated: boolean
  format?: 'text' | 'markdown' | 'html'
  projectId?: string
}

/** 电脑系统电量快照；未知值使用 null，时间为 Unix 毫秒。 */
export interface RemoteBattery {
  status: 'available' | 'no-battery' | 'unknown' | 'unsupported' | 'error'
  percent: number | null
  charging: boolean | null
  pluggedIn: boolean | null
  updatedAt: number
}

/** 真实硬件采样；热区不是 CPU 核心，标识包含数据来源以区分设备。 */
export interface RemoteTemperatureSensor {
  id: string
  label: string
  kind: 'cpu' | 'gpu' | 'thermal-zone'
  celsius: number
  /** 每个传感器的来源；旧代理仅提供快照级来源。 */
  source?: Exclude<RemoteTemperature['source'], null>
}

/** 当前可读传感器的最高温度，未知时不携带旧数据，时间为 Unix 毫秒。 */
export interface RemoteTemperature {
  status: 'available' | 'unavailable' | 'unsupported' | 'error'
  source:
    | 'libre-hardware-monitor'
    | 'open-hardware-monitor'
    | 'nvidia-smi'
    | 'acpi'
    | null
  celsius: number | null
  sensors: RemoteTemperatureSensor[]
  /** 电脑系统热区，供详情展示及独立的电脑温度邮件提醒使用。 */
  thermalZones?: RemoteTemperatureSensor[]
  alertCelsius: number
  recoveryCelsius: number
  updatedAt: number
  /** 当前采集或接口不可用的原因，不携带凭据。 */
  reason?: string
}

/** 电脑目录的一层分页列表，手机不参与本地文件系统访问。 */
export interface RemoteDirectoryPage {
  path: string
  parentPath: string | null
  /** Docker 挂载目录在服务器上的路径，仅用于显示。 */
  displayPath?: string
  directoryScope?: 'docker'
  /** 提供远端电脑系统信息，目录选择器据此显示对应路径示例。 */
  platform?: 'win32' | 'darwin' | 'linux'
  entries: { name: string; path: string }[]
  nextCursor: string | null
}

/** 系统目录窗口返回的电脑路径；取消选择时接口返回 null。 */
export interface RemoteDirectorySelection {
  path: string
  name: string
}

export interface ServerProjectDirectoryStatus {
  root: string
  path: string
}

export interface RemoteItem {
  id: string
  type: string
  text: string
  /** CLI 标注的消息阶段，用于区分执行中的说明与最终答复。 */
  phase?: 'commentary' | 'final_answer'
  /** 随助手消息送达，通过会话回复作答，不占用同步提问请求。 */
  asyncQuestions?: { title: string; options?: string[] | null }[]
  status?: string
  attachments?: RemoteAttachment[]
  changes?: RemoteFileChange[]
  presentation?: import('./mixedAnswer').MixedAnswer
}

/** CLI 已返回的文件变更；不通过手机路径读取电脑文件。 */
export interface RemoteFileChange {
  path: string
  diff: string
  kind?: 'add' | 'delete' | 'update'
  movePath?: string
}

/** 已保存在电脑上的附件，客户端不提供任意电脑路径。 */
export interface RemoteAttachment {
  id: string
  /** 统一代理确认的原上传标识，用于将 CLI 回填与本地消息对应；读取仍使用 id。 */
  sourceId?: string
  name: string
  size: number
  mime: string
  kind: 'image' | 'file'
  /** 导入历史的原文件无法恢复时保留名称及明确原因。 */
  unavailableReason?: string
}

export interface RemoteTurn {
  id: string
  status: string
  items: RemoteItem[]
  error?: string
  /** 本轮开始的 Unix 毫秒时间戳。 */
  startedAt?: number
  /** 本轮结束的 Unix 毫秒时间戳。 */
  completedAt?: number
  /** CLI 返回的实际耗时，单位为毫秒。 */
  durationMs?: number
  /** 此轮实际使用的接入、模型及推理设置。 */
  execution?: RemoteExecution
  /** 本轮记忆的归属与独立索引，用于稍后压缩或归档时保存。 */
  soul?: { agentId: string; checkpointId: string; at: number }
  /** 本轮实际提供给模型的知识库和智能体记忆引用，随会话历史保存。 */
  knowledgeCitations?: import('./personalKnowledge').KnowledgeCitation[]
}

/** 会话的执行选择；接入凭据始终保留在电脑端。 */
export interface RemoteExecution {
  provider: import('./apiConnections').CliProvider
  model?: string
  effort?: string
  fast?: boolean
}

export type RemotePermissionMode = 'full' | 'ask'

export interface RemoteConversation {
  knowledgeScope?: ConversationKnowledgeScope
  /** 会话固定的智能体，空串跟随默认，旧会话可沿用客户端设置。 */
  agentId?: string
  id: string
  projectId: string
  name: string
  updatedAt: number
  turns: RemoteTurn[]
  context?: RemoteContextUsage | null
  readOnly?: boolean
  /** 当前会话的工具权限；旧会话未保存时默认为完全访问。 */
  permissionMode?: RemotePermissionMode
  running?: boolean
  unread?: boolean
  archived?: boolean
  /** 桌面端当前存在该会话的历史日志。 */
  desktopAvailable?: boolean
  execution?: RemoteExecution
  /** 执行选择修订号，用于拒绝另一设备的过期修改。 */
  executionRevision?: number
  /** 当前原生会话所属接入；执行选择在下一轮生效时可能与其不同。 */
  sourceProvider?: import('./apiConnections').CliProvider
  /** 原执行引擎暂不可用时，统一历史仍可查看并选择其他引擎。 */
  executionError?: string
  /** 旧版浏览器草稿和模型偏好的迁移来源，不包含路径或凭据。 */
  legacySource?: {
    provider: import('./apiConnections').CliProvider
    projectId: string
    threadId: string
  }
}

/** 手机持久化的个性化与邮件偏好，不包含 SMTP 凭据。 */
export interface RemoteUserSettings {
  customInstructions: string
  /** 当前会话选中的智能体标识，跨 CLI 保持一致。 */
  agentId?: string
  /** 电脑端生成的接力资料；与用户提示词分开校验并保存至原生队列。 */
  workspaceContext?: string
  emailEnabled: boolean
  emailAddress: string
}

/** Soul 存储位置与旧版共享默认开关。 */
export interface SoulMemoryStatus {
  directory: string
  enabled: boolean
}

export interface SoulAgentSettings {
  enabled: boolean
  level: 'low' | 'medium' | 'high'
  /** 保留最近的本地日历天数，null 表示长期保留。 */
  retentionDays: number | null
  saveOn: SoulSaveTrigger[]
  showSaveNotice: boolean
}

export const soulSaveTriggers = [
  'messageAccepted',
  'questionAnswered',
  'turnCompleted',
  'manualCompaction',
  'automaticCompaction',
  'archived',
] as const

export type SoulSaveTrigger = (typeof soulSaveTriggers)[number]

export interface SoulProgress {
  date: string
  title: string
}

/** 会话记忆的磁盘保存状态。 */
export interface SoulMemoryActivity {
  agentId: string
  threadId: string
  turnId: string
  state: 'saving' | 'saved' | 'saveFailed'
}

/** 最近一次上下文占用，与累计计费 token 数区分。 */
export interface RemoteContextUsage {
  usedTokens: number
  contextWindow: number | null
  updatedAt: number
}

export interface RemoteApproval {
  id: string
  threadId: string
  turnId: string
  kind: 'command' | 'file'
  description: string
  reason?: string
}

/** 电脑持有的待执行输入；附件只传展示元数据。 */
export interface RemoteQueuedPrompt {
  kind?: 'compact'
  movingToNewThread?: boolean
  executionTarget?: string
  id: string
  projectId: string
  threadId: string
  provider?: import('./apiConnections').CliProvider
  text: string
  model?: string
  effort?: string
  fast?: boolean
  attachments: RemoteAttachment[]
  status: 'pending' | 'sending' | 'error'
  error: string
}

export interface RemotePromptQueue {
  threadId: string
  revision: number
  entries: RemoteQueuedPrompt[]
  acceptedIds: string[]
  instanceId?: string
  acceptedId?: string
}

export interface RemoteInputQuestion {
  id: string
  header: string
  question: string
  isOther?: boolean
  isSecret?: boolean
  multiSelect?: boolean
  options?: { label: string; description: string }[] | null
}

export interface RemoteInputRequest {
  id: string
  threadId: string
  turnId: string
  itemId: string
  questions: RemoteInputQuestion[]
}

export interface RemoteMessage {
  version: 1
  type: 'request' | 'response' | 'event'
  requestId?: string
  action: string
  payload: unknown
  error?: { message: string }
}

export interface RemoteModel {
  contextWindow?: number
  id: string
  name: string
  isDefault: boolean
  defaultEffort: string
  efforts: string[]
  /** CLI 实际提供的 Fast 服务档位，缺失表示不支持。 */
  fastServiceTier?: string
}

/** 各接入的真实模型目录，仅包含公开登录状态和模型元数据。 */
export interface RemoteModelCatalogEntry {
  dormant?: boolean
  provider: CliProvider
  authentication?: RemoteCliAuthentication['state']
  models: RemoteModel[]
  error?: string
}

/** 电脑端发现的技能元数据，不包含技能文件正文。 */
export interface RemoteSkill {
  name: string
  displayName: string
  description: string
  path: string
  enabled: boolean
  /** CLI 实际公布的斜杠命令；存在时直接插入命令，不构造文件路径。 */
  command?: string
}

export interface RemoteSkillCatalog {
  skills: RemoteSkill[]
  errors: string[]
}

export interface RemoteUsageWindow {
  usedPercent: number
  windowDurationMins: number
  resetsAt: number
}

export interface RemoteUsageBucket {
  id: string
  name: string
  primary: RemoteUsageWindow | null
  secondary: RemoteUsageWindow | null
}

export interface RemoteUsageResetCredit {
  id: string
  expiresAt: number | null
}

export interface RemoteUsageResetCredits {
  availableCount: number
  credits?: RemoteUsageResetCredit[] | null
}

export interface RemoteUsage {
  buckets: RemoteUsageBucket[]
  /** 本地模型接入始终不限额。 */
  localModel?: true
  /** 官方返回的套餐名称，不据此推断额度或订阅权益。 */
  planName?: string
  /** 用量未提供时仍可显示真实周期；旧客户端继续将缺失的 windows 视为未知。 */
  usagePeriod?: {
    label: string
    windowDurationMins: number | null
    resetsAt: number | null
  }
  /** 服务商直接返回的 Key 计费额度；与账户钱包和实际 token 数量分开。 */
  apiUsage?: {
    unit: 'CNY' | 'USD' | 'quota'
    total: number | null
    used: number | null
    remaining: number | null
    unlimited: boolean
    expiresAt: number | null
    account?: { used?: number; remaining: number }
    windows?: {
      name: string
      used: number
      total: number
      remaining: number
      resetsAt: number | null
    }[]
  }
  /** Monetary balances returned by the active account, without currency conversion. */
  balances?: {
    currency: 'CNY' | 'USD'
    total: string
    granted: string
    toppedUp: string
  }[]
  accountAvailable?: boolean
  /** Local CLI usage and dated reference prices; estimates are not account invoices. */
  billing?: {
    scope: string
    models: {
      model: string
      requests: number | null
      input: number | null
      output: number | null
      cacheHit: number | null
      cacheMiss: number | null
      reasoning: number | null
      estimatedMin: number | null
      estimatedMax: number | null
    }[]
    pricing: {
      source: string
      checkedAt: string
      currency: 'CNY' | 'USD'
      rates: {
        model: string
        currency: 'CNY' | 'USD'
        cacheHit: [number, number]
        cacheMiss: [number, number]
        output: [number, number]
      }[]
      peakHours: string
      tools: string
    } | null
    warnings: string[]
  }
  /** 按账号实际返回的额度窗口显示；缺失周期和重置时间不推算。 */
  windows?: {
    id: string
    label: string
    usedPercent: number
    windowDurationMins: number | null
    resetsAt: number | null
  }[]
  fetchedAt: number
  unavailableReason?: string
  rateLimitResetCredits?: RemoteUsageResetCredits | null
}

export interface RemoteThreadUsage {
  projectId: string
  threadId: string
  execution: Pick<RemoteExecution, 'provider' | 'model'>
  usage: RemoteUsage
}

export type RemoteUsageResetOutcome =
  'reset' | 'alreadyRedeemed' | 'nothingToReset' | 'noCredit'

export interface RemoteUsageResetResult {
  outcome: RemoteUsageResetOutcome
  usage: RemoteUsage
}
