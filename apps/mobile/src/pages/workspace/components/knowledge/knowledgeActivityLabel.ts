import type { KnowledgeRetrievalActivity } from '@coder/protocol/knowledgeEmbedding'

/** 会话和小R共用的检索提示。
 * @param activity 本轮检索结果。
 * @param count 当前可见的引用数量。
 */
export function knowledgeActivityLabel(
  activity?: KnowledgeRetrievalActivity,
  count = activity?.citations?.length ?? 0,
) {
  if (count) {
    return (
      '已引用 ' +
      count +
      ' 段资料' +
      (activity?.partial ? ' · 部分资料索引尚未就绪' : '')
    )
  }

  switch (activity?.stage) {
    case 'searching':
      return '正在检索资料…'
    case 'indexing':
      return '资料正在建立索引，本轮可用资料不足'
    case 'found':
      return (
        '已引用 ' +
        (activity.citations?.length ?? 0) +
        ' 段资料' +
        (activity.partial ? ' · 部分资料索引尚未就绪' : '')
      )
    case 'empty':
      return '未检索到相关资料'
    case 'failed':
      return '资料检索失败，本轮继续普通问答'
    default:
      return ''
  }
}
