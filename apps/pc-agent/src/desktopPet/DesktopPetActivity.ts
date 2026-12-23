import type { CliProvider } from '@coder/protocol/apiConnections'

type Activity = 'idle' | 'working' | 'waiting' | 'success' | 'error'
type Outcome = { activity: 'success' | 'error'; cue: number; queuedAt: number }

interface ActiveTask {
  turnId?: string
  requests: Set<string>
}

export class DesktopPetActivity {
  private providers = new Map<CliProvider, Map<string, ActiveTask>>()
  private terminal?: Outcome & { expires: number }
  private outcomes: Outcome[] = []
  private completed = new Set<string>()
  private cue = 0

  /** 投影任务事件，只保留运行中的回合和待处理请求标识。
   * @param provider 任务来源。
   * @param action 现有代理事件名称。
   * @param value 现有代理事件参数。
   */
  observe(provider: CliProvider, action: string, value: unknown) {
    if (action === 'device.offline') {
      this.providers.delete(provider)

      return
    }

    if (
      !new RegExp(
        '^(thread\\.status|turn\\.(started|completed)|(?:input|approval)\\.(request|resolved))$',
      ).test(action)
    ) {
      return
    }

    const event = value as {
      threadId?: string
      turn?: { id?: string; status?: string }
      running?: boolean
      id?: string
    } | null

    if (!event?.threadId) {
      return
    }

    const tasks = this.providers.get(provider) ?? new Map<string, ActiveTask>()
    const task = tasks.get(event.threadId)

    if (action === 'turn.started') {
      if (!task || (task.turnId && task.turnId !== event.turn?.id)) {
        tasks.set(event.threadId, {
          turnId: event.turn?.id,
          requests: new Set(),
        })
      } else {
        task.turnId = event.turn?.id
      }
    } else if (action === 'thread.status' && event.running === true) {
      if (!task) {
        tasks.set(event.threadId, { requests: new Set() })
      }
    } else if (action === 'turn.completed') {
      if (task?.turnId && event.turn?.id && task.turnId !== event.turn.id) {
        return
      }

      tasks.delete(event.threadId)
      const status = event.turn?.status

      if (status === 'completed' || status === 'failed') {
        const key = JSON.stringify([provider, event.threadId, event.turn?.id])

        if (!event.turn?.id || !this.completed.has(key)) {
          this.completed.add(key)

          if (this.completed.size > 100) {
            this.completed.delete(this.completed.values().next().value!)
          }
          const outcome: Outcome = {
            activity: status === 'completed' ? 'success' : 'error',
            cue: ++this.cue,
            queuedAt: Date.now(),
          }

          if (this.outcomes.length >= 8) {
            this.outcomes.shift()
          }

          this.outcomes.push(outcome)
        }
      }
    } else if (action === 'thread.status' && event.running === false) {
      tasks.delete(event.threadId)
    } else if (event.id && action.endsWith('.request')) {
      const pending = task ?? { requests: new Set<string>() }

      pending.requests.add(action.split('.')[0] + ':' + event.id)

      tasks.set(event.threadId, pending)
    } else if (event.id && action.endsWith('.resolved')) {
      task?.requests.delete(action.split('.')[0] + ':' + event.id)
    }

    if (tasks.size) {
      this.providers.set(provider, tasks)
    } else {
      this.providers.delete(provider)
    }
  }

  /** Return active native conversations with at least one unresolved request. */
  *pendingThreads() {
    for (const [provider, tasks] of this.providers) {
      for (const [threadId, task] of tasks) {
        if (task.requests.size) {
          yield { provider, threadId }
        }
      }
    }
  }

  /** 每个结束事件先短暂播放一次动画，然后恢复并行任务的状态。
   * @param now 当前状态快照时间。
   */
  state(now = Date.now()): {
    activity: Activity
    cue: number
    runningCount: number
  } {
    if (!this.terminal || this.terminal.expires <= now) {
      while (this.outcomes.length && now - this.outcomes[0].queuedAt > 20000) {
        this.outcomes.shift()
      }
      const outcome = this.outcomes.shift()

      this.terminal = outcome
        ? {
            ...outcome,
            expires: now + 2300,
          }
        : undefined
    }

    let runningCount = 0
    let waiting = false

    for (const tasks of this.providers.values()) {
      for (const { requests } of tasks.values()) {
        if (requests.size) {
          waiting = true
        } else {
          runningCount++
        }
      }
    }

    if (this.terminal) {
      return {
        activity: this.terminal.activity,
        cue: this.terminal.cue,
        runningCount,
      }
    }

    return {
      activity: waiting ? 'waiting' : runningCount ? 'working' : 'idle',
      cue: 0,
      runningCount,
    }
  }
}
