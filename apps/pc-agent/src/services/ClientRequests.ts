import type { AgentClient } from '../websocket/AgentGateway'
import { readWebPage } from './WebPage'
import { createSpeechSession } from './TencentSpeech'

/** 各运行时独立限制网页并发和同一客户端的语音请求频率。 */
export class ClientRequests {
  private webRequests = new Set<AgentClient>()
  private speechRequests = new WeakMap<AgentClient, number>()

  /** 处理需要按连接限流的请求，网页获取失败后立即释放名额。
   * @param action 请求种类。
   * @param client 发起请求的已认证连接。
   * @param payload 网页地址等请求字段。
   */
  async handle(
    action: 'webpage.read' | 'speech.session',
    client: AgentClient,
    payload: Record<string, unknown>,
  ) {
    if (action === 'webpage.read') {
      if (this.webRequests.has(client) || this.webRequests.size >= 4) {
        throw new Error('电脑正在获取网页，请稍后重试')
      }

      this.webRequests.add(client)

      try {
        return await readWebPage(payload.url)
      } finally {
        this.webRequests.delete(client)
      }
    }

    if (Date.now() - (this.speechRequests.get(client) || 0) < 1000) {
      throw new Error('语音请求过于频繁，请稍后重试')
    }

    this.speechRequests.set(client, Date.now())

    return createSpeechSession()
  }
}
