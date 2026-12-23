export type { ProtocolEnvelope } from './envelope'
export type { RemoteProject } from './remote'

export type TurnStatus =
  'idle' | 'starting' | 'inProgress' | 'completed' | 'interrupted' | 'failed'
export type ChatItemType =
  'userMessage' | 'agentMessage' | 'plan' | 'commandExecution' | 'fileChange'
