export const RemoteAction = {
  DEVICE_STATUS: 'device.status',
  DEVICE_BATTERY: 'device.battery',
  DEVICE_BATTERY_CHANGED: 'device.battery.changed',
  DEVICE_TEMPERATURE: 'device.temperature',
  DEVICE_TEMPERATURE_CHANGED: 'device.temperature.changed',
  DEVICE_MEMORY: 'device.memory',
  DEVICE_PROCESS_MEMORY: 'device.processMemory',
  PROJECT_LIST: 'project.list',
  THREAD_LIST: 'thread.list',
  THREAD_START: 'thread.start',
  THREAD_READ: 'thread.read',
  TURN_START: 'turn.start',
  TURN_STEER: 'turn.steer',
  TURN_INTERRUPT: 'turn.interrupt',
  TURN_AGENT_DELTA: 'turn.agentDelta',
  TURN_COMPLETED: 'turn.completed',
  APPROVAL_REQUEST: 'approval.request',
  APPROVAL_RESPONSE: 'approval.response',
  USAGE_UPDATE: 'usage.updated',
} as const

export type RemoteActionType = (typeof RemoteAction)[keyof typeof RemoteAction]
