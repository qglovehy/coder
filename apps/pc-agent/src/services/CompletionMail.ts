import { conversationAnswer } from '@coder/protocol/conversationMixedAnswer'
import { sendSmtp, smtpConfiguration, type MailContent } from './SmtpMail'
import { mailEnvironment } from './MailConfiguration'
import type { RemoteTurn, RemoteUserSettings } from '@coder/protocol/remote'

interface MailJob {
  turnId: string
  recipient: string
  project: string
  prompt: string
  replies: Map<string, string>
}

/** 管理电脑发起任务的完成通知，不依赖手机是否仍在该会话或在线。 */
export class CompletionMail {
  private jobs = new Map<string, MailJob>()

  /** 注入发信函数与配置探测，测试不会向真实邮箱发送。
   * @param send 发信传输实现。
   * @param configured SMTP 是否具有完整配置。
   */
  constructor(
    private send: (content: MailContent) => Promise<void> = sendSmtp,
    private configured: () => boolean = () => Boolean(smtpConfiguration()),
  ) {}

  /** 返回可供设置界面展示的状态，不返回发信授权码。 */
  status() {
    return {
      configured: this.configured(),
      defaultRecipient: mailEnvironment().SMTP_TO?.trim() || '',
    }
  }

  /** 开始跟踪一轮任务的设置快照，默认关闭不创建邮件任务。
   * @param threadId 已打开的会话。
   * @param project 项目显示名称。
   * @param prompt 用户的任务要求。
   * @param settings 手机持久化的开关及收信地址。
   */
  begin(
    threadId: string,
    project: string,
    prompt: string,
    settings: RemoteUserSettings,
  ) {
    if (!settings.emailEnabled) {
      this.jobs.delete(threadId)

      return
    }

    if (!this.configured()) {
      throw new Error(
        '电脑尚未配置完整的 SMTP 发信信息，请先关闭邮件通知或完成配置',
      )
    }

    this.jobs.set(threadId, {
      turnId: '',
      recipient: settings.emailAddress,
      project,
      prompt: prompt.slice(0, 2000),
      replies: new Map(),
    })
  }

  /** 将同步开始事件绑定到本轮邮件任务。
   * @param threadId 会话标识。
   * @param turnId 已启动的任务标识。
   */
  started(threadId: string, turnId: string) {
    const job = this.jobs.get(threadId)

    if (job && !job.turnId) {
      job.turnId = turnId
    }
  }

  /** 收集助手结果，不收集执行命令、附件或密钥配置。
   * @param threadId 会话标识。
   * @param turnId 当前任务标识。
   * @param itemId 回复执行项标识。
   * @param text 真实回复或增量文本。
   * @param delta 是否为流式追加内容。
   */
  reply(
    threadId: string,
    turnId: string,
    itemId: string,
    text: string,
    delta = false,
  ) {
    const job = this.jobs.get(threadId)

    if (job && job.turnId === turnId) {
      job.replies.set(
        itemId,
        (delta ? (job.replies.get(itemId) || '') + text : text).slice(-12000),
      )

      if (job.replies.size > 32) {
        job.replies.delete(job.replies.keys().next().value!)
      }
    }
  }

  /** 正常完成时只发送一次结果摘要，停止或失败不发送。
   * @param threadId 会话标识。
   * @param turn Codex 确认的终态任务。
   */
  async completed(threadId: string, turn: RemoteTurn) {
    const job = this.jobs.get(threadId)

    if (!job || job.turnId !== turn.id) {
      return
    }

    this.jobs.delete(threadId)

    if (turn.status !== 'completed') {
      return
    }
    const final = conversationAnswer(
      turn.items
        .filter((item) => item.type === 'agentMessage')
        .map((item) => item.text)
        .filter(Boolean)
        .at(-1) ||
      [...job.replies.values()].filter(Boolean).at(-1) ||
      '任务已完成，请打开 CodeR 查看结果。',
      turn.items.flatMap(({ attachments }) => attachments ?? []),
    ).text

    await this.send({
      to: job.recipient,
      subject:
        'CodeR · 任务已完成 · ' +
        job.project.replace(new RegExp('[\\r\\n]', 'g'), ' ').slice(0, 80),
      text: [
        '项目：' + job.project,
        '会话：' + threadId,
        '任务：' + job.prompt,
        '',
        '执行结果：',
        final.slice(0, 12000),
      ].join('\n'),
    })
  }

  /** 请求拒绝或代理退出时释放未完成的邮件任务。
   * @param threadId 要取消的会话，省略则取消全部。
   */
  cancel(threadId?: string) {
    if (threadId) {
      this.jobs.delete(threadId)
    } else {
      this.jobs.clear()
    }
  }
}
