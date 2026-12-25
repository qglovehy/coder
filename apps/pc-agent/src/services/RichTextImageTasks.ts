import { createHash } from 'node:crypto'
import type { AssistantModel } from '@coder/protocol/assistant'
import { attachmentLimits } from '@coder/protocol/attachments'
import {
  richTextImageCountLimit,
  richTextImagePromptLimit,
  type RichTextImageTarget,
  type RichTextImageTaskResult,
} from '@coder/protocol/richText'
import { isAttachmentImage } from './AttachmentStore'
import type { KnowledgeNoteImages } from './KnowledgeNoteImages'
import type { PersonalAssistant } from './PersonalAssistant'
import type { PersonalKnowledge } from './PersonalKnowledge'

type Reference = KnowledgeNoteImages['images'][number]
type ImageJob = {
  index: number
  count: number
  prompt: string
  referenceId?: string
}
type Generation = {
  model: AssistantModel
  instructions?: string
  signal: AbortSignal
  job: ImageJob
  reference?: Reference
}

/** Validate and hand off an editor request before returning a task receipt.
 * @param assistant The current computer's task service.
 * @param knowledge The destination library.
 * @param input Untrusted authenticated request.
 * @param readReferences Copy verified caller-owned image uploads.
 * @param generate Use the image tool belonging to the selected model.
 */
export async function startRichTextImageTask(
  assistant: PersonalAssistant,
  knowledge: Pick<PersonalKnowledge, 'imageTaskTarget' | 'saveTaskImages'>,
  input: Record<string, unknown>,
  readReferences: (ids: string[]) => Promise<Reference[]>,
  generate: (input: Generation) => Promise<Buffer[]>,
) {
  const { requestId, target, jobs, model } = input as {
    requestId?: unknown
    target?: RichTextImageTarget
    jobs?: ImageJob[]
    model?: AssistantModel
  }

  if (
    typeof requestId !== 'string' ||
    !new RegExp('^[a-zA-Z0-9_-]{8,80}$').test(requestId) ||
    !target ||
    !['note', 'source'].includes(target.kind) ||
    typeof target.id !== 'string' ||
    !target.id ||
    target.id.length > 200 ||
    !Array.isArray(jobs) ||
    !jobs.length ||
    jobs.length > richTextImageCountLimit ||
    (model !== undefined &&
      (!model ||
        typeof model.id !== 'string' ||
        !model.id ||
        typeof model.effort !== 'string' ||
        (model.agentId !== undefined && typeof model.agentId !== 'string'))) ||
    jobs.some(
      (job) =>
        !job ||
        !Number.isSafeInteger(job.index) ||
        job.index < 0 ||
        job.index > richTextImageCountLimit ||
        !Number.isSafeInteger(job.count) ||
        job.count < 1 ||
        job.count > richTextImageCountLimit ||
        typeof job.prompt !== 'string' ||
        !job.prompt.trim() ||
        job.prompt.length > richTextImagePromptLimit ||
        (job.referenceId !== undefined && typeof job.referenceId !== 'string'),
    ) ||
    new Set(jobs.map(({ index }) => index)).size !== jobs.length
  ) {
    throw new Error('生图任务要求无效')
  }
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([target, jobs, model]))
    .digest('hex')
  const previous = assistant.existingProgramTask(requestId, fingerprint)

  if (previous) {
    return previous
  }
  const { title, count } = knowledge.imageTaskTarget(target)
  const requested = jobs.reduce((total, job) => total + job.count, 0)

  if (count + requested > richTextImageCountLimit) {
    throw new Error('每份正文最多保存 8 张图片，请减少生成张数')
  }
  const ids = [
    ...new Set(
      jobs.flatMap(({ referenceId }) => (referenceId ? [referenceId] : [])),
    ),
  ]
  const references = await readReferences(ids)
  const referenceMap = new Map(ids.map((id, index) => [id, references[index]]))

  return assistant.startProgramTask(
    {
      id: requestId,
      kind: 'richText.images',
      title: '为「' + title + '」生成 ' + requested + ' 张图片',
      fingerprint,
      model,
    },
    async (context) => {
      const images: Reference[] = []
      let total = 0

      for (const job of jobs) {
        context.signal.throwIfAborted()
        const result = await generate({
          ...context,
          job,
          reference: job.referenceId
            ? referenceMap.get(job.referenceId)
            : undefined,
        })

        if (result.length !== job.count) {
          throw new Error('生图工具未返回要求的张数')
        }

        for (const bytes of result) {
          const mime = [
            'image/png',
            'image/jpeg',
            'image/webp',
            'image/gif',
          ].find((type) => isAttachmentImage(bytes, type))

          total += bytes.length

          if (
            !mime ||
            bytes.length > attachmentLimits.fileBytes ||
            total > attachmentLimits.totalBytes
          ) {
            throw new Error('生成的图片格式无效或超过附件大小上限')
          }

          images.push({ name: '生成图片 ' + (images.length + 1), mime, bytes })
        }
      }

      context.signal.throwIfAborted()
      const saved = knowledge.saveTaskImages(target, {
        images,
        generatedBy: requestId,
      })
      const result: RichTextImageTaskResult = {
        kind: 'richText.images',
        images: {},
      }
      let offset = 0

      for (const job of jobs) {
        result.images[job.index] = saved.slice(offset, offset + job.count)

        offset += job.count
      }

      return { result, reply: '图片已保存到原笔记或资料' }
    },
  )
}
