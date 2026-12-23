import type { RemoteItem } from '../types/protocol'
import {
  commandStatusLabels,
  toolStatusLabels,
  toolTitles,
} from '../dictionaries/tool'

/** 将工具消息转换成紧凑行标题，命令输出保留在展开详情中。
 * @param item 电脑代理返回的执行项。
 */
export function toolHeading(item: RemoteItem) {
  if (item.type !== 'commandExecution') {
    return toolTitles[item.type] || item.type
  }
  const command =
    new RegExp('^\\$[ \\t]*([^\\r\\n]*)').exec(item.text)?.[1]?.trim() || '命令'
  const status = commandStatusLabels[item.status || ''] || '执行'

  return `${status} ${command}`
}

/** 汇总连续执行记录，折叠时仍可看到数量、运行和异常状态。
 * @param items 按执行顺序排列的命令、思考、搜索、工具调用与文件变更记录。
 * @param turnStatus 所属任务状态，终态任务不再显示过期的运行标记。
 */
export function activitySummary(items: RemoteItem[], turnStatus?: string) {
  const counts = {
    commandExecution: 0,
    reasoning: 0,
    webSearch: 0,
    toolCall: 0,
    fileChange: 0,
  }
  const ended = ['completed', 'failed', 'interrupted'].includes(
    turnStatus || '',
  )
  let running = false
  let failed = 0
  let declined = 0

  for (const item of items) {
    const type = item.type === 'mcpToolCall' ? 'toolCall' : item.type

    if (Object.prototype.hasOwnProperty.call(counts, type)) {
      counts[type as keyof typeof counts] += 1
    }

    running ||= !ended && ['inProgress', 'running'].includes(item.status || '')

    failed += Number(item.status === 'failed')

    declined += Number(item.status === 'declined')
  }

  const details = [
    counts.commandExecution ? `${counts.commandExecution} 条命令` : '',
    counts.reasoning ? `${counts.reasoning} 段思考` : '',
    counts.webSearch ? `${counts.webSearch} 次搜索` : '',
    counts.toolCall ? `${counts.toolCall} 次工具调用` : '',
    counts.fileChange ? `${counts.fileChange} 次文件变更` : '',
  ].filter(Boolean)
  const status = [
    running ? '正在运行' : '',
    failed ? `${failed} 项失败` : '',
    declined ? `${declined} 项已拒绝` : '',
  ]
    .filter(Boolean)
    .join(' · ')
  const first = items[0]
  const firstStatus =
    ended && ['inProgress', 'running'].includes(first?.status || '')
      ? undefined
      : first?.status

  return {
    title:
      items.length === 1
        ? toolHeading({ ...first, status: firstStatus })
        : ['执行过程', ...details].join(' · '),
    status:
      status ||
      (items.length === 1 && items[0].type !== 'commandExecution'
        ? toolStatusLabels[firstStatus || '']
        : undefined),
  }
}
