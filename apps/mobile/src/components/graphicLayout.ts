import type { MixedAnswerBlock } from '@coder/protocol/mixedAnswer'

export type Graphic = Extract<MixedAnswerBlock, { type: 'chart' | 'flowchart' }>

/** Lay out by dependency depth using input order for ties and cycles.
 * @param graph Validated nodes and edges.
 */
export function flowPoints(graph: Extract<Graphic, { type: 'flowchart' }>) {
  const incoming = new Map(graph.nodes.map(({ id }) => [id, 0]))
  const next = new Map(graph.nodes.map(({ id }) => [id, [] as string[]]))
  const depth = new Map<string, number>()

  for (const { from, to, feedback } of graph.edges) {
    if (from !== to && !feedback) {
      incoming.set(to, incoming.get(to)! + 1)

      next.get(from)!.push(to)
    }
  }

  const queue = [...incoming]
    .filter(([, count]) => count === 0)
    .map(([id]) => id)

  while (incoming.size) {
    const id = queue.shift() ?? incoming.keys().next().value!
    const level = depth.get(id) ?? 0

    depth.set(id, level)

    incoming.delete(id)

    for (const target of next.get(id)!) {
      const count = incoming.get(target)

      if (count !== undefined) {
        depth.set(target, Math.max(depth.get(target) ?? 0, level + 1))

        incoming.set(target, count - 1)

        if (count === 1) {
          queue.push(target)
        }
      }
    }
  }

  const levels = new Map<number, string[]>()

  for (const { id } of graph.nodes) {
    const level = depth.get(id)!
    const ids = levels.get(level) ?? []

    ids.push(id)

    levels.set(level, ids)
  }

  return graph.nodes.map(({ id, label, description, tone }) => {
    const level = depth.get(id)!
    const row = levels.get(level)!

    return {
      id,
      name: description ? label + '\n' + description : label,
      tone,
      x: (row.indexOf(id) - (row.length - 1) / 2) * 148,
      y: level * 84,
    }
  })
}
