import assert from 'node:assert/strict'
import test from 'node:test'
import { workspaceActions } from '../src/services/assistantWorkspace'
import { transport } from '../src/services/transport'
import { createPinia, setActivePinia } from 'pinia'

/** 为暂停会话测试创建独立的工作台操作和 Pinia 实例。 */
function createActions() {
  setActivePinia(createPinia())

  return workspaceActions({
    active: () => true,
    add: () => {},
    start: async () => {},
    open: async () => {},
    progress: () => {},
    importedFile: () => undefined,
  })
}

/** 构造带有运行中会话的代理列表回复。 */
function listedRunningThread() {
  return {
    threads: [
      {
        id: 'thread-1',
        projectId: 'project-1',
        name: '正在执行',
        running: true,
        updatedAt: 1,
        turns: [],
      },
    ],
    nextCursor: null,
  }
}

test('停止指定运行会话前重读活动任务，并核对停止结果', async (context) => {
  const actions = createActions()
  const requests: { action: string; payload?: Record<string, unknown> }[] = []
  let resumeCount = 0

  context.mock.method(
    transport,
    'request',
    async (action: string, payload?: Record<string, unknown>) => {
      requests.push({ action, payload })

      if (action === 'project.list') {
        return [{ id: 'project-1', name: '示例项目' }]
      }

      if (action === 'thread.list') {
        return listedRunningThread()
      }

      if (action === 'thread.resume') {
        resumeCount++

        return {
          thread: {
            id: 'thread-1',
            projectId: 'project-1',
            turns: [],
            running: resumeCount === 1,
          },
          activeTurnId: resumeCount === 1 ? 'turn-1' : '',
          approvals: [],
        }
      }

      if (action === 'turn.interrupt') {
        return { interrupted: true }
      }

      assert.fail('unexpected request ' + action)
    },
  )

  assert.equal(
    await actions['thread.stop']({ project: '示例项目', thread: '正在执行' }),
    '目标会话已停止',
  )

  assert.deepEqual(
    requests.map(({ action }) => action),
    [
      'project.list',
      'thread.list',
      'thread.resume',
      'turn.interrupt',
      'thread.resume',
    ],
  )

  assert.equal(requests[3]?.payload?.threadId, 'thread-1')

  assert.equal(requests[3]?.payload?.turnId, 'turn-1')

  assert.equal(requests[4]?.payload?.forceReload, true)
})

test('列表仍显示运行中时，以实时状态确认目标会话已经停止', async (context) => {
  const actions = createActions()
  const requests: string[] = []

  context.mock.method(
    transport,
    'request',
    async (action: string) => {
      requests.push(action)

      if (action === 'project.list') {
        return [{ id: 'project-1', name: '示例项目' }]
      }

      if (action === 'thread.list') {
        return listedRunningThread()
      }

      if (action === 'thread.resume') {
        return {
          thread: {
            id: 'thread-1',
            projectId: 'project-1',
            turns: [],
            running: false,
          },
          activeTurnId: '',
          approvals: [],
        }
      }

      assert.fail('unexpected request ' + action)
    },
  )

  assert.equal(
    await actions['thread.stop']({ project: '示例项目', thread: '正在执行' }),
    '目标会话已经停止',
  )

  assert.deepEqual(requests, ['project.list', 'thread.list', 'thread.resume'])
})
