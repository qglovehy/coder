export interface ProtocolEnvelope<T = unknown> {
  version: 1
  type: 'request' | 'response' | 'event'
  requestId?: string
  eventId?: string
  deviceId: string
  timestamp: number
  action: string
  payload: T
}
