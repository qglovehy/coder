import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { apiCliTypes, type CliProvider } from '@coder/protocol/apiConnections'
import { CONVERSATION_SNAPSHOT_LIMIT } from '@coder/protocol/thread'
import { AcpSessions } from '../src/acp/AcpSessions'
import { WorkspaceHistory } from '../src/services/WorkspaceHistory'
import { workspaceHandoff } from '../src/services/WorkspaceHandoff'

/** 创建独立历史目录，清理前校验真实绝对路径范围。
 * @param context 测试生命周期。
 */
function directory(context: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'coder-history-limit-'))

  context.after(() => {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()))

    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    })
  })

  return root
}

/** 构造包含早期约定与近期正文的一百轮历史。 */
function turns() {
  return Array.from({ length: 100 }, (_, index) => ({
    id: 'turn-' + index,
    status: 'completed',
    items: [
      {
        id: 'input-' + index,
        type: 'userMessage',
        text: index ? '第 ' + index + ' 轮' : '最初约定：保留现有权限',
      },
    ],
  }))
}

for (const provider of ['deepseek', 'grok'] as const) {
  test(
    provider + ' 原生会话与归档只返回最近一轮，完整导出与重启保留全部历史',
    (context) => {
      const root = directory(context)
      const sessions = new AcpSessions(root, provider)
      const session = sessions.create('project', root, '')

      session.turns = turns()

      {
        const acp = sessions as AcpSessions

        acp.save(session)

        assert.equal(acp.public(session).turns.length, 1)

        assert.equal(acp.public(session, true, false, 80).turns.length, 80)

        assert.equal(acp.public(session).turns[0].id, 'turn-99')

        assert.equal(acp.public(session, true, true).turns.length, 100)

        session.archived = true

        acp.save(session)

        const restored = new AcpSessions(root, provider)

        assert.equal(restored.public(restored.get(session.id)).turns.length, 1)
      }

      assert.equal(session.turns.length, 100)
    },
  )
}

const providers: CliProvider[] = [
  'codex',
  'deepseek',
  ...apiCliTypes.map(
    (_type, index) => `api-${String(index).repeat(32)}` as CliProvider,
  ),
]

for (const [index, provider] of providers.entries()) {
  test(
    provider.startsWith('api-')
      ? apiCliTypes[index - 2] + ' API 统一会话只传最近一轮，接力保留完整历史'
      : provider + ' 统一会话只传最近一轮，接力保留完整历史',
    (context) => {
      const root = directory(context)
      const history = new WorkspaceHistory(root)
      const record = history.create('project', {
        provider,
        model: 'actual-model',
      })

      record.turns = turns()

      history.save(record)
      const snapshot = history.public(record)

      assert.equal(CONVERSATION_SNAPSHOT_LIMIT, 1)

      assert.equal(snapshot.turns.length, 1)

      assert.equal(history.public(record, true, 80).turns.length, 80)

      assert.equal(snapshot.turns[0].id, 'turn-99')

      assert.equal(snapshot.execution?.provider, provider)
      const restored = new WorkspaceHistory(root).conversations.get(record.id)!

      assert.equal(restored.turns.length, 100)

      assert.match(
        workspaceHandoff(restored),
        new RegExp('最初约定：保留现有权限'),
      )

      record.archived = true

      assert.equal(history.public(record).turns.length, 1)
    },
  )
}
