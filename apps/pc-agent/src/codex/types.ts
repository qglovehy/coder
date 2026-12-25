import type { RemoteItem } from '@coder/protocol/remote'

/** 仅在电脑代理内部使用的 Codex 原始协议结构。 */
export interface CodexItem {
  id: string
  type: string
  text?: string
  questions?: RemoteItem['asyncQuestions'] | null
  phase?: RemoteItem['phase'] | null
  status?: string
  /** imageView 返回的实际电脑图片路径。 */
  path?: string
  /** imageGeneration 保存的本轮图片路径。 */
  savedPath?: string
  content?: { type: string; text?: string; path?: string }[]
  command?: string
  aggregatedOutput?: string
  /** MCP 工具原始结果，或 imageGeneration 返回的 base64 图片。 */
  server?: string
  tool?: string
  arguments?: { action?: unknown; [key: string]: unknown }
  result?:
    | string
    | {
        content?: {
          type: string
          text?: string
          data?: string
          mimeType?: string
        }[]
        isError?: boolean
      }
  error?: { message?: string }
  changes?: {
    path: string
    diff?: string
    kind?: {
      type: 'add' | 'delete' | 'update'
      move_path?: string | null
      movePath?: string | null
    }
  }[]
  summary?: (string | { text?: string })[]
}

export interface CodexTurn {
  id: string
  status: string
  items?: CodexItem[]
  error?: { message: string }
  startedAt?: number | null
  completedAt?: number | null
  durationMs?: number | null
}

export interface CodexThread {
  id: string
  cwd: string
  status?: { type: string }
  path?: string | null
  name?: string | null
  preview?: string
  updatedAt?: number
  createdAt?: number
  turns?: CodexTurn[]
  /** 由桌面历史同步服务补充，不依赖 CLI 返回的目录信息。 */
  desktopAvailable?: boolean
}

export interface CodexThreadResponse {
  thread: CodexThread
  historyCursor?: string | null
  historyReduced?: boolean
  model?: string
  reasoningEffort?: string | null
  collaborationMode?: { mode: 'default' | 'plan' } | null
}

export interface CodexThreadList {
  data: CodexThread[]
  nextCursor: string | null
}

export interface CodexUsageWindow {
  usedPercent: number
  windowDurationMins: number
  resetsAt: number
}

export interface CodexUsageBucket {
  limitId?: string | null
  limitName?: string | null
  primary?: CodexUsageWindow | null
  secondary?: CodexUsageWindow | null
}

export interface CodexUsage {
  rateLimits?: CodexUsageBucket | null
  rateLimitsByLimitId?: Record<string, CodexUsageBucket> | null
  rateLimitResetCredits?: {
    availableCount: number
    credits?:
      | {
          id: string
          resetType: string
          status: string
          expiresAt: number | null
        }[]
      | null
  } | null
}

export interface CodexModelList {
  data: {
    model: string
    displayName: string
    isDefault: boolean
    defaultReasoningEffort: string
    supportedReasoningEfforts: { reasoningEffort: string }[]
    contextWindow?: number
    serviceTiers?: { id: string; name: string }[]
    additionalSpeedTiers?: string[]
    hidden?: boolean
  }[]
  nextCursor: string | null
}

export interface CodexSkillsList {
  data: {
    cwd: string
    skills: {
      scope?: string
      name: string
      description: string
      path: string
      enabled: boolean
      shortDescription?: string | null
      interface?: {
        displayName?: string | null
        shortDescription?: string | null
      } | null
    }[]
    errors: { path: string; message: string }[]
  }[]
}

export interface CodexNotification extends CodexUsage {
  willRetry?: boolean
  status?: { type: string }
  tokenUsage?: {
    last: { totalTokens: number }
    total: { totalTokens: number }
    modelContextWindow?: number | null
  }
  threadId?: string
  turnId?: string
  itemId?: string
  turn?: CodexTurn
  item?: CodexItem
  delta?: string
  diff?: string
  error?: { message: string }
  requestId?: string | number
}

export interface CodexServerRequest {
  id: string | number
  method: string
  params: {
    threadId: string
    turnId: string
    command?: string
    reason?: string
    itemId?: string
    questions?: unknown
  }
}
