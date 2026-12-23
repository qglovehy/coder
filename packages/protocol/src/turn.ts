export interface TurnStartPayload {
  projectId: string
  threadId?: string
  text: string
}
export interface TurnInterruptPayload {
  threadId: string
  turnId: string
}
