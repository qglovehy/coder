import type { RemoteConversationProgress } from '@coder/protocol/remote'
import { conversationProgress } from '@coder/protocol/conversationProgress'
import { conversationTitle } from '@coder/protocol/conversationTitle'
import type { RemoteConversation } from '@/types/protocol'
import type { ProjectGroup } from '@/store/project'
import type { AssistantSessionSummary } from '@coder/protocol/assistant'

export type OmniProgressRow = {
  id: string
  title: string
  updatedAt: number
  progress: string
} & (
  | {
      projectId?: undefined
      status: 'running' | 'awaitingConfirmation' | 'completed'
    }
  | {
      projectId: string
      conversation: string
      status: 'running' | 'completed' | 'failed'
    }
)

/** 生成列表中的稳定会话标识。
 * @param task 项目或小R的会话。
 */
export function progressRowKey(task: OmniProgressRow) {
  return (task.projectId || 'assistant') + ':' + task.id
}

/** 保留已有进展条目的顺序，将新出现的会话追加到底部。
 * @param previous 上一次显示的进展条目。
 * @param rows 本次收到的进展条目。
 */
export function orderProgressRows(
  previous: OmniProgressRow[],
  rows: OmniProgressRow[],
) {
  const latest = new Map(rows.map((task) => [progressRowKey(task), task]))
  const ordered: OmniProgressRow[] = []

  for (const task of previous) {
    const id = progressRowKey(task)
    const current = latest.get(id)

    if (current) {
      ordered.push(current)

      latest.delete(id)
    }
  }

  return [...ordered, ...latest.values()]
}

/** 显示正在运行或等待确认的小R会话。
 * @param sessions 电脑代理返回的小R会话状态。
 */
export function assistantProgressRows(
  sessions: (Pick<
    AssistantSessionSummary,
    'id' | 'title' | 'running' | 'activity'
  > & {
    awaitingConfirmation: boolean
  })[],
): OmniProgressRow[] {
  return sessions
    .filter(
      ({ running, awaitingConfirmation }) => running || awaitingConfirmation,
    )
    .map<OmniProgressRow>(({ id, title, running, activity }) => ({
      id,
      title: title.trim().split('\n', 1)[0],
      updatedAt: activity?.updatedAt ?? 0,
      status: running ? 'running' : 'awaitingConfirmation',
      progress: running ? activity?.text || '小R正在处理' : '',
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

/** 为普通运行会话附上工作目录、名称和最近一条可读进展。
 * @param groups 当前连接的项目列表。
 * @param current 已打开的会话。
 * @param busy 当前会话是否仍在执行。
 * @param summaries 电脑发来的后台会话状态，用于确认归属和排序。
 */
export function runningTasks(
  groups: ProjectGroup[],
  current?: RemoteConversation | null,
  busy = false,
  summaries: ReadonlyMap<string, RemoteConversationProgress> = new Map(),
) {
  const tasks = new Map<string, OmniProgressRow>()

  for (const project of groups) {
    const threads = new Map(
      project.threads.map((thread) => [thread.id, thread]),
    )
    const ids = new Set(project.runningThreadIds)

    for (const thread of project.threads) {
      if (thread.running && thread.projectId === project.id) {
        ids.add(thread.id)
      }
    }

    if (
      busy &&
      current?.projectId === project.id &&
      ['starting', 'inProgress'].includes(
        current.turns[current.turns.length - 1]?.status || '',
      )
    ) {
      ids.add(current.id)
    }

    for (const id of ids) {
      const active = current?.id === id && current.projectId === project.id
      const thread = active ? current : threads.get(id)
      const candidate = summaries.get(id)
      const summary =
        candidate?.projectId === project.id ? candidate : undefined

      if (
        thread?.archived ||
        (thread && thread.projectId !== project.id) ||
        tasks.has(id)
      ) {
        continue
      }
      const updatedAt = thread?.updatedAt || 0

      tasks.set(id, {
        id,
        projectId: project.id,
        status: 'running',
        title: project.name,
        conversation: summary?.title.trim() || conversationTitle(thread, ''),
        progress: summary?.text.trim() ?? conversationProgress(thread),
        updatedAt: Math.max(
          summary?.updatedAt || 0,
          updatedAt < 1e12 ? updatedAt * 1000 : updatedAt,
          thread?.turns[thread.turns.length - 1]?.startedAt || 0,
        ),
      })
    }
  }

  return [...tasks.values()].sort((a, b) => b.updatedAt - a.updatedAt)
}
