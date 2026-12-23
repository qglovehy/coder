import assert from 'node:assert/strict'
import test from 'node:test'
import {
  toNativeTaskPayload,
  toWorkspacePayload,
} from '../src/services/WorkspaceProtocol'

const identity = {
  projectId: 'project',
  threadId: 'thread',
  bindingKey: 'binding_with_underscore',
  resource: (attachment: {
    id: string
    name: string
    size: number
    mime: string
    kind: 'file' | 'image'
  }) => ({ ...attachment, id: 'resource_' + attachment.id }),
}

test('协议边界统一任务、活动任务、消息和附件，保留队列标识及空状态，不修改原对象', () => {
  const source = {
    threadId: 'native-thread',
    projectId: 'native-project',
    activeTurnId: 'native_turn',
    turns: [
      {
        id: 'native_turn',
        items: [
          {
            id: 'message',
            attachments: [
              {
                id: 'file',
                name: 'file.txt',
                size: 1,
                mime: 'text/plain',
                kind: 'file',
              },
            ],
          },
        ],
      },
    ],
    promptQueue: {
      threadId: 'native-thread',
      entries: [{ id: 'queue-entry' }],
    },
    empty: { activeTurnId: '' },
  }
  const original = structuredClone(source)
  const translated = toWorkspacePayload(identity, source) as typeof source

  assert.equal(translated.activeTurnId, translated.turns[0].id)

  assert.equal(translated.threadId, 'thread')

  assert.equal(translated.projectId, 'project')

  assert.equal(
    translated.turns[0].items[0].id,
    'binding_with_underscore_message',
  )

  assert.equal(translated.turns[0].items[0].attachments[0].id, 'resource_file')

  assert.equal(translated.promptQueue.entries[0].id, 'queue-entry')

  assert.equal(translated.promptQueue.threadId, 'thread')

  assert.equal(translated.empty.activeTurnId, '')

  assert.deepEqual(source, original)
})

test('任务标识往返保持原文，其他来源和空任务不能被用于引导或中断', () => {
  const native = 'native_turn_with_underscore'
  const translated = toWorkspacePayload(identity, { activeTurnId: native }) as {
    activeTurnId: string
  }
  const request = { expectedTurnId: translated.activeTurnId, text: '继续' }
  const restored = toNativeTaskPayload(
    identity.bindingKey,
    'turn.steer',
    request,
  )

  assert.equal(restored.expectedTurnId, native)

  assert.equal(request.expectedTurnId, translated.activeTurnId)

  for (const action of ['turn.steer', 'turn.interrupt', 'promptQueue.steer']) {
    for (const id of ['', 'other_binding_turn', native]) {
      assert.throws(
        () =>
          toNativeTaskPayload(identity.bindingKey, action, {
            expectedTurnId: id,
          }),
        new RegExp('任务不属于当前执行会话'),
      )
    }
  }
})

test('队列条目的编辑和移动只处理条目，无关的旧任务字段不会参与转换', () => {
  const payload = {
    id: 'queued',
    text: '更新',
    turnId: '',
    expectedTurnId: 'old-binding_turn',
  }

  for (const action of [
    'promptQueue.edit',
    'promptQueue.move',
    'promptQueue.remove',
    'promptQueue.retry',
  ]) {
    assert.deepEqual(
      toNativeTaskPayload(identity.bindingKey, action, payload),
      { id: 'queued', text: '更新' },
    )
  }

  assert.equal(payload.expectedTurnId, 'old-binding_turn')
})
