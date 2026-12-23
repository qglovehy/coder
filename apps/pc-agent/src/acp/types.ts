import type { acpQuestion } from './AcpQuestions'

export interface AcpConfiguration {
  port: number
  token: string
  dataDirectory: string
  cliDirectory: string
  binary: string
  binaryArgs: string[]
  environment: NodeJS.ProcessEnv
}

/** Provider-specific ACP startup and authentication; protocol handling stays shared. */
export interface AcpDriver {
  provider: 'grok' | 'gemini'
  label: string
  args: string[]
  defaultMode?: string
  clientPermissions?: boolean
  sessionMeta?: Record<string, unknown>
  clientMeta?: Record<string, unknown>
  authMeta?: Record<string, unknown>
  requireAuthentication?: boolean
  questionMethod?: string
  question?: typeof acpQuestion
  sessionUpdateMethod?: string
  contextUsage?: (frame: Record<string, unknown>) => {
    usedTokens?: number
    contextWindow?: number
  }
  taskError?: (message: string) => string
  binary: (environment: NodeJS.ProcessEnv) => {
    binary: string
    binaryArgs: string[]
  }
  authMethod?: (configuration: AcpConfiguration, methods: string[]) => string
}
