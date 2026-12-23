import type { RemoteTurn } from '../types/protocol'
import type { AssistantTurn } from '@coder/protocol/assistant'

export type TurnTiming = Pick<
  RemoteTurn,
  'status' | 'startedAt' | 'completedAt' | 'durationMs'
> & { elapsedBeforeStartMs?: number }

/** 校验已记录的时间值，缺失值不能当作零秒耗时。
 * @param value 本轮时间戳或耗时。
 */
function validTime(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/** 优先使用 CLI 最终耗时，执行中按开始时间计算，结束后不继续增长。
 * @param turn 当前轮次的状态和毫秒时间字段。
 * @param now 当前设备的 Unix 毫秒时间戳。
 */
export function turnDuration(turn: TurnTiming, now: number): number | null {
  if (turn.status !== 'inProgress' && validTime(turn.durationMs)) {
    return turn.durationMs
  }

  if (!validTime(turn.startedAt) || turn.startedAt === 0) {
    return null
  }
  const end = turn.status === 'inProgress' ? now : turn.completedAt

  if (!validTime(end)) {
    return null
  }

  return Math.max(0, end - turn.startedAt) + (turn.elapsedBeforeStartMs ?? 0)
}

/** 汇总小R的思考耗时和项目执行耗时。
 * @param turn 小R回复及对应的项目任务。
 */
export function assistantTurnTiming(turn: AssistantTurn): TurnTiming {
  const replyTiming: TurnTiming = {
    status: turn.reply || turn.error ? 'completed' : 'inProgress',
    startedAt: turn.retryStartedAt ?? turn.startedAt,
    completedAt: turn.completedAt,
  }
  const task = turn.feature?.task
  const timing = task?.timing
  const running = turn.feature?.status === 'running'
  // 旧代理未记录执行时段时，用首条进展作为可见的执行起点。
  const executionStart = timing ? timing.startedAt : task?.progress?.[0]?.at

  if (!timing && !(running && validTime(executionStart))) {
    return replyTiming
  }
  const elapsed =
    (turnDuration({ ...replyTiming, status: 'completed' }, 0) ?? 0) +
    (timing?.elapsedMs ?? 0)

  return running && validTime(executionStart)
    ? {
        status: 'inProgress',
        startedAt: executionStart,
        elapsedBeforeStartMs: elapsed,
      }
    : { status: 'completed', durationMs: elapsed }
}

/** 把毫秒耗时转换为中文分钟、秒，保留不足一分钟的秒数。
 * @param duration 已校验的毫秒耗时。
 */
export function formatTurnDuration(duration: number): string {
  if (!validTime(duration)) {
    return '--'
  }

  const seconds = Math.floor(Math.max(0, duration) / 1000)
  const minutes = Math.floor(seconds / 60)

  return minutes ? `${minutes}分钟${seconds % 60}秒` : `${seconds}秒`
}
