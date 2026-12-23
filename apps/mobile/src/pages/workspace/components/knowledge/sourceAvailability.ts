import {
  canAnalyzeKnowledgeSource,
  type KnowledgeSource,
} from '@coder/protocol/personalKnowledge'

/** Describe what can actually be retrieved from a registered source.
 * @param source Stored source metadata, including older imports.
 */
export function sourceAvailability(source: KnowledgeSource) {
  if (source.folder) {
    return '按需检索文件夹'
  }

  if (source.bytes) {
    return source.file || source.url ? '可检索摘录' : '可检索正文'
  }

  if (canAnalyzeKnowledgeSource(source)) {
    return '可分析作品信息'
  }

  return source.file ? '仅保存原件' : source.url ? '仅保存链接' : '无可检索正文'
}
