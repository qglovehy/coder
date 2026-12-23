import type {
  KnowledgeCategory,
  KnowledgeFinding,
} from '@coder/protocol/personalKnowledge'

const dimensions = {
  reasoning: '判断力',
  personality: '价值取舍',
  communication: '沟通调节',
  work: '项目执行',
  knowledge: '经验运用',
  goals: '目标复盘',
} satisfies Partial<Record<KnowledgeCategory, string>>

/** Count unique cited sources per dimension in the current analysis.
 * @param findings Findings returned by the active knowledge snapshot.
 */
export function profileEvidence(findings: KnowledgeFinding[]) {
  return Object.entries(dimensions).map(([category, name]) => {
    const evidence = findings.filter(
      (item) => item.category === category && item.sources.length,
    )
    const sources = [...new Set(evidence.flatMap((item) => item.sources))]

    return {
      name,
      sources,
      count: sources.length,
      description: evidence.map((item) => item.markdown).join('\n\n'),
    }
  })
}
