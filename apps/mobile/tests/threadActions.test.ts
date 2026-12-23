import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { usePreferencesStore } from '../src/store/preferences'
import { useWorkspaceStore } from '../src/store/workspace'
import { useThreadActions } from '../src/composables/useThreadActions'
import { transport } from '../src/services/transport'
import { message } from '../src/services/message'

test('切换电脑后旧请求不能关闭新弹窗，重复提交只发送一次，保存失败保留目标', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()

  context.after(() => scope.stop())
  const preferences = usePreferencesStore()
  const store = useWorkspaceStore()
  const actions = scope.run(() => useThreadActions(ref(true)))!
  const thread = {
    id: 'same-id',
    name: 'A',
    projectId: 'project',
    updatedAt: 1,
    turns: [],
  }
  const requests: Array<ReturnType<typeof Promise.withResolvers<void>>> = []
  const success = context.mock.method(message, 'success', () => {})

  context.mock.method(transport, 'request', () => {
    const pending = Promise.withResolvers<void>()

    requests.push(pending)

    return pending.promise
  })

  actions.manageThread(thread, 'rename')
  const first = actions.saveThread('名字')

  await actions.saveThread('重复')

  assert.equal(requests.length, 1)

  preferences.agentUrl = 'ws://second.test'

  assert.equal(Boolean(store.managedThread), false)

  actions.manageThread({ ...thread, name: 'B' }, 'archive')
  const second = actions.saveThread('')

  requests[0].resolve()

  await first

  assert.equal(success.mock.callCount(), 0)

  assert.equal(store.managementLoading, true)

  assert.equal(store.managedThread?.name, 'B')

  requests[1].reject(new Error('保存中断'))

  await second

  assert.equal(store.managementLoading, false)

  assert.equal(store.managementError, '保存中断')

  assert.equal(store.managedThread?.name, 'B')
  const retry = actions.saveThread('')

  requests[2].resolve()

  await retry

  assert.equal(success.mock.callCount(), 1)

  assert.equal(store.managedThread, null)
})
