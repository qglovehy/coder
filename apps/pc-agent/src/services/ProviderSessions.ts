import { writePrivateJson } from './privateJson'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { RemoteConversation } from '@coder/protocol/remote'
import { CONVERSATION_SNAPSHOT_LIMIT } from '@coder/protocol/thread'
import { conversationTitle } from '@coder/protocol/conversationTitle'
import { permissionMode } from './ThreadPermissions'

interface Session extends RemoteConversation {
  cwd: string
  instructions: string
}

/** 每个 CLI 实例独享一个目录和一个索引。 */
export class ProviderSessions<Fields extends object> {
  private sessions = new Map<string, Session & Fields>()

  /** 校验历史，并将重启前的未完成任务标为中断。
   * @param directory 接入的私有目录。
   * @param label 错误消息中的接入名称。
   * @param initial 新会话的私有字段。
   * @param valid 校验存档中的接入专属字段。
   * @param inferTitle 是否从正文提取默认标题。
   */
  constructor(
    private directory: string,
    private label: string,
    private initial: Fields,
    valid: (session: Session & Fields) => boolean,
    private inferTitle: boolean,
  ) {
    mkdirSync(directory, { recursive: true })

    for (const file of readdirSync(directory)) {
      if (!new RegExp('^[a-f\\d-]{36}\\.json$', 'i').test(file)) {
        continue
      }

      const session = JSON.parse(
        readFileSync(join(directory, file), 'utf8'),
      ) as Session & Fields

      if (
        !session ||
        file !== session.id + '.json' ||
        typeof session.projectId !== 'string' ||
        !session.projectId ||
        typeof session.cwd !== 'string' ||
        !isAbsolute(session.cwd) ||
        typeof session.instructions !== 'string' ||
        !valid(session) ||
        typeof session.name !== 'string' ||
        !Number.isFinite(session.updatedAt) ||
        !Array.isArray(session.turns) ||
        session.turns.some(
          (turn) =>
            !turn ||
            typeof turn.id !== 'string' ||
            typeof turn.status !== 'string' ||
            !Array.isArray(turn.items) ||
            turn.items.some(
              (item) =>
                !item ||
                typeof item.id !== 'string' ||
                typeof item.type !== 'string' ||
                typeof item.text !== 'string',
            ),
        )
      ) {
        throw new Error(`${this.label} 会话存储损坏：` + file)
      }

      session.permissionMode = permissionMode(session.permissionMode)

      let recovered = session.running === true

      session.running = false

      for (const turn of session.turns) {
        if (turn.status === 'inProgress') {
          recovered = true

          turn.status = 'interrupted'

          turn.error = `${this.label} 代理已重启，请检查任务结果后继续`

          turn.completedAt = Date.now()
        }
      }

      this.sessions.set(session.id, session)

      if (recovered) {
        this.save(session)
      }
    }
  }

  /** Create a private session before its first CLI prompt.
   * @param projectId Verified project identifier.
   * @param cwd Project working directory.
   * @param instructions Validated custom system instructions.
   */
  create(projectId: string, cwd: string, instructions: string) {
    const session: Session & Fields = {
      id: randomUUID(),
      permissionMode: 'full',
      projectId,
      cwd,
      instructions,
      ...this.initial,
      name: '新会话',
      updatedAt: Math.floor(Date.now() / 1000),
      turns: [],
      running: false,
    }

    this.save(session)

    return session
  }

  /** Find an owned CLI conversation; caller must check its project.
   * @param id Remote session identifier.
   */
  get(id: string) {
    const session = this.sessions.get(id)

    if (!session) {
      throw new Error(`${this.label} 会话不存在`)
    }

    return session
  }

  /** Return a timestamp-ordered page, rejecting invalid cursors.
   * @param projectId Optional project filter.
   * @param archived Whether to list archived conversations.
   * @param cursor Last page offset.
   */
  list(projectId?: string, archived = false, cursor?: string) {
    const offset = cursor === undefined ? 0 : Number(cursor)

    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      (cursor !== undefined && String(offset) !== cursor)
    ) {
      throw new Error(`${this.label} 会话分页游标无效`)
    }

    const sessions = [...this.sessions.values()]
      .filter(
        (session) =>
          (!projectId || session.projectId === projectId) &&
          Boolean(session.archived) === archived,
      )
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))

    return {
      threads: sessions
        .slice(offset, offset + 30)
        .map((session) => this.public(session, false)),
      nextCursor: offset + 30 < sessions.length ? String(offset + 30) : null,
    }
  }

  /** Expose only the existing mobile protocol fields.
   * @param session Private stored conversation.
   * @param history Whether to include conversation turns.
   * @param complete Whether to export all turns for the unified workspace.
   * @param historyLimit Client conversation window.
   */
  public(
    session: Session & Fields,
    history = true,
    complete = false,
    historyLimit = CONVERSATION_SNAPSHOT_LIMIT,
  ): RemoteConversation {
    return structuredClone({
      permissionMode: permissionMode(session.permissionMode),
      id: session.id,
      projectId: session.projectId,
      name:
        this.inferTitle && session.name === '新会话'
          ? conversationTitle({ turns: session.turns })
          : session.name,
      updatedAt: session.updatedAt,
      turns: history
        ? complete
          ? session.turns
          : session.turns.slice(-historyLimit)
        : [],
      running: session.running,
      archived: Boolean(session.archived),
      readOnly: Boolean(session.archived),
      context: session.context || null,
    })
  }

  /** Atomically persist the history before reporting acceptance to clients.
   * @param session Complete updated ACP conversation.
   */
  save(session: Session & Fields) {
    const target = join(this.directory, session.id + '.json')

    writePrivateJson(target, session)

    this.sessions.set(session.id, session)
  }

  /** Check whether storage for this session already exists.
   * @param id Session identifier.
   */
  exists(id: string) {
    return (
      existsSync(join(this.directory, id + '.json')) && this.sessions.has(id)
    )
  }
}
