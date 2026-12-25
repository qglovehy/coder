import type { RemoteAttachment, RemoteItem, RemoteTurn } from './remote'
import {
  mixedAnswerImageIds,
  mixedAnswerVersion,
  type MixedAnswerBlock,
} from './mixedAnswer'
import {
  conversationAnswer,
  conversationMixedFence,
} from '../../mixed-answer/src/conversationMixedAnswer'
export * from '../../mixed-answer/src/conversationMixedAnswer'

/** Store and publish readable Markdown alongside any explicit presentation.
 * @param turn Unified final turn containing the authoritative items and attachments.
 */
export function presentConversationTurn(turn: RemoteTurn): RemoteTurn {
  if (turn.status !== 'completed') {
    return turn
  }
  const files = turn.items.flatMap(({ attachments }) => attachments ?? [])

  const items = turn.items.map((item) =>
    item.type === 'agentMessage' &&
    typeof item.text === 'string' &&
    item.text.includes(conversationMixedFence)
      ? { ...item, ...conversationAnswer(item.text, files) }
      : item,
  )
  const generated = items
    .filter(
      ({ type, status }) =>
        (type === 'imageGeneration' && status === 'completed') ||
        type === 'imageView',
    )
    .flatMap(
      ({ attachments }) =>
        attachments?.filter(
          ({ kind, unavailableReason }) =>
            kind === 'image' && !unavailableReason,
        ) ?? [],
    )
  const reply = items
    .slice()
    .reverse()
    .find(
      ({ type, phase }) => type === 'agentMessage' && phase !== 'commentary',
    )

  const replyImages =
    reply?.attachments?.filter(
      ({ kind, unavailableReason }) => kind === 'image' && !unavailableReason,
    ) ?? []

  if (reply && (replyImages.length || generated.length)) {
    const displayed = new Set(
      items.flatMap(({ presentation }) =>
        presentation ? [...mixedAnswerImageIds(presentation)] : [],
      ),
    )
    const photos = new Map(
      [...replyImages, ...generated].map((file) => [file.id, file]),
    )

    items[items.indexOf(reply)] = presentGeneratedImages(
      reply,
      [...photos.values()],
      displayed,
    )

    for (const [index, item] of items.entries()) {
      if (
        item.type === 'imageGeneration' &&
        item.attachments?.some(({ id }) => photos.has(id))
      ) {
        const remaining = item.attachments.filter(({ id }) => !photos.has(id))

        items[index] = {
          ...item,
          attachments: remaining.length ? remaining : undefined,
        }
      }
    }
  }

  return { ...turn, items }
}

/** Include generated images in the reply using the ordinary attachment renderer.
 * @param reply The final assistant response.
 * @param generated Images registered by completed generation items in this turn.
 * @param displayed Images already referenced by authored components.
 */
export function presentGeneratedImages(
  reply: RemoteItem,
  generated: readonly RemoteAttachment[],
  displayed: ReadonlySet<string> = reply.presentation
    ? mixedAnswerImageIds(reply.presentation)
    : new Set(),
): RemoteItem {
  const attachments = new Map(reply.attachments?.map((file) => [file.id, file]))
  const sections =
    reply.presentation?.sections ??
    (reply.text.trim()
      ? [
          {
            heading: null,
            blocks: [
              { type: 'markdown' as const, text: reply.text, citations: [] },
            ],
          },
        ]
      : [])
  const images = []

  for (const [index, file] of generated.entries()) {
    const { id } = file

    attachments.set(id, file)

    if (!displayed.has(id)) {
      const label = '生成图片 ' + (index + 1)

      images.push({ assetId: id, alt: label, caption: label })
    }
  }
  const updated = { ...reply, attachments: [...attachments.values()] }

  if (
    !images.length ||
    sections.length >= 16 ||
    (!reply.presentation && reply.text.length > 10_000)
  ) {
    return updated
  }
  const blocks: MixedAnswerBlock[] = []

  for (
    let offset = 0;
    offset < images.length && blocks.length < 24;
    offset += 8
  ) {
    const group = images.slice(offset, offset + 8)

    blocks.push(
      group.length === 1
        ? { type: 'image', citations: [], ...group[0] }
        : { type: 'imageGrid', citations: [], images: group },
    )
  }

  return {
    ...updated,
    presentation: {
      version: mixedAnswerVersion,
      lead: reply.presentation?.lead ?? null,
      sections: [...sections, { heading: null, blocks }],
    },
  }
}
