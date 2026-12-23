import type { Dispatcher } from 'undici'
import { readWebPage } from './WebPage'

export const assistantWebReader = {
  name: 'coder__read_webpage',
  description:
    '一次性读取本轮用户给出的公网 HTTP(S) 网页正文。读指定网页、摘要或提取信息时优先使用，不需要创建工具。',
  inputSchema: {
    type: 'object',
    properties: { url: { type: 'string' } },
    required: ['url'],
    additionalProperties: false,
  },
}

/** 通过已有网页读取服务取得资料，仅接受用户本轮给出的链接。
 * @param args CLI 为只读工具传入的网址。
 * @param message 本轮用户消息和追加要求。
 * @param signal 调用方取消信号。
 * @param connection 测试使用的网络边界。
 */
export async function readAssistantWebPage(
  args: { url?: unknown } | undefined,
  message: string,
  signal: AbortSignal,
  connection?: Dispatcher,
) {
  const url = args?.url

  if (
    typeof url !== 'string' ||
    Object.keys(args ?? {}).length !== 1 ||
    !message.includes(url)
  ) {
    throw new Error('请使用本轮用户消息中给出的公网网页链接')
  }
  const page = await readWebPage(url, connection, signal)
  const text = page.text.slice(0, 20000)

  return {
    text:
      [page.title, page.url, text].join('\n\n') +
      (page.truncated || text.length < page.text.length
        ? '\n\n正文已截取。'
        : ''),
  }
}
