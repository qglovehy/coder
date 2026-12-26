import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { attachmentLimits } from '@coder/protocol/attachments'
import type { CliProvider } from '@coder/protocol/apiConnections'
import type { RemoteExecution } from '@coder/protocol/remote'
import {
  taskScheduleAttachmentScope,
  taskScheduleDateLimit,
  taskScheduleRepeats,
  usesChinaCalendar,
} from '@coder/protocol/taskSchedule'
import type {
  TaskSchedule,
  TaskScheduleList,
  TaskScheduleRun,
} from '@coder/protocol/taskSchedule'
import type { AgentClient } from '../websocket/AgentGateway'
import type { AttachmentStore } from './AttachmentStore'
import {
  chinaCalendarYears,
  nextChinaCalendarTime,
} from './TaskScheduleCalendar'

type StoredTask = TaskSchedule & { execution: RemoteExecution }
type TaskPort = {
  start: (task: StoredTask, run: TaskScheduleRun) => Promise<string>
  ready: (execution: RemoteExecution) => Promise<void>
  status: (threadId: string) => Pick<TaskScheduleRun, 'state' | 'error'>
  changed: () => void
}

/** 计算下一次执行时间，重复任务沿用电脑端的本地钟点。
 * @param task 保存的计划。
 * @param now 计算基准时间。
 */
function nextTime(
  task: Pick<TaskSchedule, 'at' | 'repeat' | 'dates'>,
  now: number,
) {
  if (task.repeat === 'custom') {
    return task.dates?.find((date) => date > now) ?? null
  }

  if (task.repeat === 'workday' || task.repeat === 'holiday') {
    return nextChinaCalendarTime(task.at, task.repeat, now)
  }

  if (task.at > now) {
    return task.at
  }

  if (task.repeat === 'once') {
    return null
  }
  const original = new Date(task.at)
  const next = new Date(now)

  next.setHours(
    original.getHours(),
    original.getMinutes(),
    original.getSeconds(),
    0,
  )

  if (task.repeat === 'weekly') {
    next.setDate(next.getDate() + ((original.getDay() - next.getDay() + 7) % 7))
  }

  if (+next <= now) {
    next.setDate(next.getDate() + (task.repeat === 'daily' ? 1 : 7))
  }

  return +next
}

const active = (run: TaskScheduleRun) =>
  run.state === 'starting' || run.state === 'queued' || run.state === 'running'

/** 在电脑端保存任务，使用稳定会话标识恢复已领取的执行。 */
export class TaskSchedules {
  private tasks: StoredTask[] = []
  private timer: ReturnType<typeof setInterval>
  private starting = false
  private closed = false
  private blocked = new Map<CliProvider, { until: number; message: string }>()

  /** 加载任务并开始检查到期时间。
   * @param path 本机任务文件。
   * @param port 受控的会话执行和状态查询。
   * @param attachments 电脑端附件存储。
   */
  constructor(
    private path: string,
    private port: TaskPort,
    private attachments?: AttachmentStore,
  ) {
    try {
      const saved = JSON.parse(readFileSync(path, 'utf8'))

      if (
        !Array.isArray(saved) ||
        saved.some(
          (task) =>
            !task?.id || !task.execution?.provider || !Array.isArray(task.runs),
        )
      ) {
        throw new Error('定时任务数据损坏')
      }

      this.tasks = saved
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error
      }
    }

    this.timer = setInterval(() => {
      void this.tick().catch(() =>
        console.warn('定时任务检查失败，请检查任务文件是否可写'),
      )
    }, 1000)

    this.timer.unref()
  }

  /** 持久化成功后再更新列表和界面。
   * @param next 完整任务列表。
   */
  private save(next: StoredTask[]) {
    const temporary = this.path + '.' + randomUUID() + '.tmp'

    try {
      writeFileSync(temporary, JSON.stringify(next), {
        encoding: 'utf8',
        mode: 0o600,
      })

      renameSync(temporary, this.path)

      this.tasks = next
    } finally {
      rmSync(temporary, { force: true })
    }

    this.port.changed()
  }

  /** 更新单条任务，同时保留其他连接已经保存的任务。
   * @param updated 要保存的任务。
   */
  private replace(updated: StoredTask) {
    this.save(
      this.tasks.map((task) => (task.id === updated.id ? updated : task)),
    )
  }

  /** 返回已保存的计划和执行进度。
   * @param action 请求的操作。
   * @param payload 来自已认证连接的输入。
   * @param execution 创建时选择的电脑端接入。
   * @param client 上传任务附件的连接。
   */
  handle(
    action: string,
    payload: unknown,
    execution: RemoteExecution,
    client?: AgentClient,
  ): TaskScheduleList {
    if (action === 'run') {
      throw new Error('立即执行前需要检查模型接入')
    }

    if (action !== 'list') {
      this.mutate(action, payload, execution, client)
    }

    return {
      tasks: this.tasks.map(
        ({
          id,
          revision,
          enabled,
          nextAt,
          runs,
          name,
          text,
          at,
          repeat,
          dates,
          attachments,
          execution,
        }) => ({
          id,
          revision,
          enabled,
          nextAt,
          runs,
          name,
          text,
          at,
          repeat,
          dates,
          attachments,
          provider: execution.provider,
          runBlocked: this.blocked.get(execution.provider)?.message,
        }),
      ),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      calendarYears: chinaCalendarYears,
      customDates: true,
      attachmentScope: this.attachments && taskScheduleAttachmentScope,
    }
  }

  /** 验证计划以及当前版本，避免覆盖其他设备的修改。
   * @param action 请求的操作。
   * @param payload 待校验的字段。
   * @param execution 任务使用的电脑端接入。
   * @param client 上传任务附件的连接。
   */
  private mutate(
    action: string,
    payload: unknown,
    execution: RemoteExecution,
    client?: AgentClient,
  ) {
    const input = (payload || {}) as Record<string, unknown>
    const task = this.tasks.find(({ id }) => id === input.id)
    const now = Date.now()

    if (action === 'create' || action === 'update') {
      const name = typeof input.name === 'string' ? input.name.trim() : ''
      const text = typeof input.text === 'string' ? input.text.trim() : ''
      const { at, repeat } = input

      if (
        !name ||
        name.length > 80 ||
        text.length > 12000 ||
        typeof at !== 'number' ||
        !Number.isSafeInteger(at) ||
        at > now + 366 * 86400000 ||
        !taskScheduleRepeats.includes(repeat as TaskSchedule['repeat'])
      ) {
        throw new Error('请填写任务名称、执行内容和一年内的有效时间')
      }
      const repeatMode = repeat as TaskSchedule['repeat']
      let dates: number[] | undefined

      if (repeatMode === 'custom') {
        const values = input.dates

        if (
          !Array.isArray(values) ||
          !values.length ||
          values.length > taskScheduleDateLimit ||
          values.some(
            (date) =>
              !Number.isSafeInteger(date) || date > now + 366 * 86400000,
          ) ||
          new Set(values).size !== values.length
        ) {
          throw new Error('请选择最多 30 个不同的执行时间，须在一年内')
        }

        dates = [...values].sort((a, b) => a - b)

        if (dates[0] !== at) {
          throw new Error('开始时间必须和第一个自定义时间一致')
        }
      }
      const ids = input.attachmentIds
      const previous = task?.attachments ?? []

      if (
        ids !== undefined &&
        (!Array.isArray(ids) ||
          ids.length > attachmentLimits.count ||
          ids.some((id) => typeof id !== 'string') ||
          new Set(ids).size !== ids.length)
      ) {
        throw new Error('附件列表无效')
      }
      const attachmentIds =
        (ids as string[] | undefined) ?? previous.map(({ id }) => id)

      if (
        action === 'create' &&
        task &&
        task.name === name &&
        task.text === text &&
        task.at === at &&
        task.repeat === repeatMode &&
        JSON.stringify(task.dates) === JSON.stringify(dates) &&
        JSON.stringify(attachmentIds) ===
          JSON.stringify(previous.map(({ id }) => id))
      ) {
        return
      }

      if (at <= now) {
        throw new Error('请选择未来的执行时间')
      }

      if (!text && !attachmentIds.length) {
        throw new Error('请填写任务内容或添加附件')
      }

      if (action === 'update' && (!task || task.revision !== input.revision)) {
        throw new Error('任务已变化，请刷新后重试')
      }

      if (action === 'update' && task?.runs.some(active)) {
        throw new Error('请等待本次执行结束后再编辑')
      }

      const kept = new Map(previous.map((item) => [item.id, item]))
      const freshIds = attachmentIds.filter((id) => !kept.has(id))

      if (freshIds.length && (!client || !this.attachments)) {
        throw new Error('电脑端暂不支持任务附件')
      }
      const fresh =
        client && this.attachments && freshIds.length
          ? this.attachments.resolve(
              client,
              taskScheduleAttachmentScope,
              freshIds,
            )
          : []
      const files = new Map([
        ...kept,
        ...fresh.map((item) => [item.id, item] as const),
      ])
      const attachments = attachmentIds.map((id) => {
        const { name, size, mime, kind } = files.get(id)!

        return { id, name, size, mime, kind }
      })

      if (
        attachments.reduce((total, item) => total + item.size, 0) >
        attachmentLimits.totalBytes
      ) {
        throw new Error('附件总计不能超过 50 MB')
      }
      const values = {
        name,
        text,
        at,
        repeat: repeatMode,
        dates,
        nextAt: nextTime({ at, repeat: repeatMode, dates }, now),
        attachments,
      }

      if (action === 'create') {
        if (
          task ||
          typeof input.id !== 'string' ||
          !new RegExp('^[a-z0-9-]{8,80}$').test(input.id)
        ) {
          throw new Error('任务标识无效，请重新打开表单')
        }

        if (this.tasks.length >= 200) {
          throw new Error('最多保存 200 条定时任务')
        }

        this.save([
          ...this.tasks,
          {
            ...values,
            id: input.id,
            revision: 1,
            enabled: true,
            runs: [],
            execution,
          },
        ])

        this.attachments?.retain(fresh)

        return
      }

      this.replace({
        ...task!,
        ...values,
        nextAt: task!.enabled ? values.nextAt : null,
        revision: task!.revision + 1,
      })

      this.attachments?.retain(fresh)

      this.releaseAttachments(
        previous.filter(({ id }) => !attachmentIds.includes(id)),
      )

      return
    }

    if (!task || task.revision !== input.revision) {
      throw new Error('任务已变化，请刷新后重试')
    }
    const updated = { ...task, revision: task.revision + 1 }

    if (action === 'pause' || action === 'resume') {
      const nextAt = action === 'resume' ? nextTime(task, now) : null

      if (
        action === 'resume' &&
        nextAt === null &&
        !usesChinaCalendar(task.repeat)
      ) {
        throw new Error('请先把执行时间改到未来')
      }

      this.replace({ ...updated, enabled: action === 'resume', nextAt })
    } else if (action === 'run') {
      if (task.runs.some(active)) {
        throw new Error('此任务已有一次执行正在进行')
      }

      this.replace(this.withRun(updated, now))
    } else if (action === 'remove') {
      if (task.runs.some(active)) {
        throw new Error('请等待本次执行结束后再删除')
      }

      this.save(this.tasks.filter((entry) => entry.id !== task.id))

      this.releaseAttachments(task.attachments ?? [])
    } else {
      throw new Error('不支持的定时任务操作')
    }
  }

  /** 清理已移除的任务附件，执行会话有自己的副本。 */
  private releaseAttachments(files: NonNullable<TaskSchedule['attachments']>) {
    for (const { id } of files) {
      try {
        this.attachments?.discard(taskScheduleAttachmentScope, [id])
      } catch {
        console.warn('定时任务附件清理失败')
      }
    }
  }

  /** 用保存任务时的接入检查登录，再验证版本并登记立即执行。 */
  async runNow(payload: unknown, execution: RemoteExecution) {
    const { id, revision } = (payload || {}) as Record<string, unknown>
    const task = this.tasks.find(
      (entry) => entry.id === id && entry.revision === revision,
    )

    if (!task) {
      throw new Error('任务已变化，请刷新后重试')
    }

    await this.checkAccess(task.execution)

    if (this.closed) {
      throw new Error('定时任务模块正在关闭')
    }

    this.mutate('run', payload, execution)

    return this.handle('list', undefined, execution)
  }

  /** 保存阻塞原因，定时检查适度重试，手动执行总是重新查询。 */
  private async checkAccess(execution: RemoteExecution, now = Date.now()) {
    try {
      await this.port.ready(execution)

      this.blocked.delete(execution.provider)
    } catch (cause) {
      const message =
        cause instanceof Error ? cause.message : '模型接入暂不可用'

      this.blocked.set(execution.provider, { until: now + 15000, message })

      throw new Error(message)
    }
  }

  /** 持久化新的一次执行，进程重启后沿用同一个执行标识。
   * @param task 当前任务。
   * @param at 本次执行时间。
   */
  private withRun(task: StoredTask, at: number): StoredTask {
    const run: TaskScheduleRun = { id: randomUUID(), at, state: 'starting' }

    return {
      ...task,
      runs: [run, ...task.runs].slice(0, 20),
    }
  }

  /** 更新一个执行记录，保留异步提交期间对计划做出的修改。
   * @param taskId 执行所属的任务标识。
   * @param run 完整执行记录。
   */
  private updateRun(taskId: string, run: TaskScheduleRun) {
    const task = this.tasks.find(({ id }) => id === taskId)

    if (task) {
      this.replace({
        ...task,
        runs: task.runs.map((entry) => (entry.id === run.id ? run : entry)),
      })
    }
  }

  /** 核对实际执行结果，领取到期计划并启动新会话。
   * @param now 当前电脑时间，可在测试中指定。
   */
  async tick(now = Date.now()) {
    if (this.starting || this.closed) {
      return
    }

    this.starting = true

    try {
      for (const snapshot of this.tasks) {
        if (this.closed) {
          return
        }
        let task = this.tasks.find(({ id }) => id === snapshot.id)

        if (!task) {
          continue
        }
        const run = task.runs.find(active)

        if (run?.threadId) {
          const status = this.port.status(run.threadId)

          if (status.state !== run.state || status.error !== run.error) {
            this.updateRun(task.id, { ...run, ...status })
          }
          continue
        }

        if (
          !run &&
          task.enabled &&
          task.nextAt === null &&
          usesChinaCalendar(task.repeat)
        ) {
          const nextAt = nextTime(task, now)

          if (nextAt !== null) {
            task = { ...task, nextAt }

            this.replace(task)
          }
        }
        const dueAt =
          task.enabled && task.nextAt !== null && task.nextAt <= now
            ? task.nextAt
            : null

        if (!run && dueAt === null) {
          continue
        }

        if ((this.blocked.get(task.execution.provider)?.until ?? 0) > now) {
          continue
        }

        try {
          await this.checkAccess(task.execution, now)
        } catch {
          continue
        }

        if (this.closed || !this.tasks.includes(task)) {
          continue
        }

        if (!run && dueAt !== null) {
          const nextAt = nextTime(task, task.repeat === 'custom' ? dueAt : now)

          task = this.withRun(
            {
              ...task,
              nextAt,
              enabled: nextAt !== null || usesChinaCalendar(task.repeat),
            },
            dueAt,
          )

          this.replace(task)
        }
        const pending = task.runs.find(active)

        if (!pending) {
          continue
        }

        let result: TaskScheduleRun

        try {
          const threadId = await this.port.start(task, pending)

          result = { ...pending, state: 'queued', threadId }
        } catch {
          result = {
            ...pending,
            state: 'failed',
            error: '提交未确认，请先到小 R 工作目录核对会话',
          }
        }

        if (!this.closed) {
          this.updateRun(task.id, result)
        }
      }
    } finally {
      this.starting = false
    }
  }

  /** 停止领取任务，已领取的会话由工作区管理。 */
  close() {
    this.closed = true

    clearInterval(this.timer)
  }
}
