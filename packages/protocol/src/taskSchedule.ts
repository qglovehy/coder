import type { CliProvider } from './apiConnections'
import type { RemoteAttachment } from './remote'

export const taskSchedulesCapability = 'taskSchedules'
export const taskScheduleAttachmentScope = 'task-schedule-attachments'
export const taskScheduleDateLimit = 30

export const taskScheduleRepeats = [
  'once',
  'daily',
  'weekly',
  'workday',
  'holiday',
  'custom',
] as const

export type TaskScheduleRepeat = (typeof taskScheduleRepeats)[number]

export function usesChinaCalendar(repeat: TaskScheduleRepeat) {
  return repeat === 'workday' || repeat === 'holiday'
}

export interface TaskScheduleValues {
  name: string
  text: string
  at: number
  repeat: TaskScheduleRepeat
  dates?: number[]
  attachments?: RemoteAttachment[]
}

export interface TaskScheduleRun {
  id: string
  at: number
  state: 'starting' | 'queued' | 'running' | 'completed' | 'failed'
  threadId?: string
  error?: string
}

export interface TaskSchedule extends TaskScheduleValues {
  id: string
  revision: number
  enabled: boolean
  nextAt: number | null
  runs: TaskScheduleRun[]
}

export interface TaskScheduleList {
  timeZone: string
  calendarYears?: number[]
  customDates?: boolean
  attachmentScope?: string
  tasks: (TaskSchedule & { provider?: CliProvider; runBlocked?: string })[]
}
