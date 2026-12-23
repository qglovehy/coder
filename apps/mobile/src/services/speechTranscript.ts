export interface RecognizedSentence {
  id: number
  text: string
}

/** 解析腾讯云 V2 句子结构与非话者模型的逐句结果，兼容 sentence/text 字段。
 * @param message 云端消息的句子列表和传统 result 字段。
 */
export function readSpeechSentences(message: {
  sentences?: unknown
  result?: unknown
}): RecognizedSentence[] {
  const value = message.sentences ?? message.result
  const group =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>).sentence_list
      : undefined
  const candidates = Array.isArray(value)
    ? value
    : Array.isArray(group)
      ? group
      : [value]
  const sentences: RecognizedSentence[] = []

  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') {
      continue
    }
    const item = candidate as Record<string, unknown>
    const rawId = item.sentence_id ?? item.index
    const id =
      typeof rawId === 'number'
        ? rawId
        : typeof rawId === 'string' && new RegExp('^\\d+$').test(rawId)
          ? Number(rawId)
          : NaN
    const text = item.sentence ?? item.text ?? item.voice_text_str

    if (Number.isSafeInteger(id) && id >= 0 && typeof text === 'string') {
      sentences.push({ id, text })
    }
  }

  return sentences
}
