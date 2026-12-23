import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, nextTick, ref } from 'vue'
import { useAgentRestart } from '../src/composables/useAgentRestart'
import { useAgentStartup } from '../src/composables/useAgentStartup'
import type { AgentStartupStatus } from '@coder/protocol/agentStartup'

test('重启需确认、合并点击，只有断线再重连才完成，断线不重发请求', async (context) => {
  const connected = ref(true)
  let confirmed = false
  let calls = 0
  const scope = effectScope()
  const agent = scope.run(() =>
    useAgentRestart({
      connected: () => connected.value,
      confirm: async () => confirmed,
      request: async () => {
        calls++

        return { restarting: true }
      },
    }),
  )!

  context.after(() => scope.stop())

  await agent.restart()

  assert.equal(calls, 0)

  assert.equal(agent.busy.value, false)

  confirmed = true

  await Promise.all([agent.restart(), agent.restart()])

  assert.equal(calls, 1)

  assert.equal(agent.busy.value, true)

  assert.match(agent.note.value, new RegExp('等待自动重连'))

  connected.value = false

  await nextTick()

  assert.equal(agent.busy.value, true)

  connected.value = true

  await nextTick()

  assert.equal(agent.busy.value, false)

  assert.match(agent.note.value, new RegExp('已重新连接'))

  assert.equal(calls, 1)
})

test('确认时断线不发送重启，失败不冒充重启成功', async (context) => {
  const connected = ref(true)
  let confirm!: (value: boolean) => void
  let calls = 0
  const scope = effectScope()
  const agent = scope.run(() =>
    useAgentRestart({
      connected: () => connected.value,
      confirm: () =>
        new Promise<boolean>((resolve) => {
          confirm = resolve
        }),
      request: async () => {
        calls++

        throw new Error('网络断开，未确认执行状态')
      },
    }),
  )!

  context.after(() => scope.stop())

  const cancelled = agent.restart()

  connected.value = false

  await nextTick()

  confirm(true)

  await cancelled

  assert.equal(calls, 0)

  connected.value = true

  await nextTick()
  const failed = agent.restart()

  confirm(true)

  await failed

  assert.equal(calls, 1)

  assert.equal(agent.busy.value, false)

  assert.equal(agent.note.value, '')

  assert.match(agent.error.value, new RegExp('未确认'))
})

test('重启未重连会超时提示，不显示虚假的完成状态', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const scope = effectScope()
  const agent = scope.run(() =>
    useAgentRestart({
      connected: () => true,
      confirm: async () => true,
      request: async () => ({ restarting: true }),
    }),
  )!

  context.after(() => scope.stop())

  await agent.restart()

  context.mock.timers.tick(60000)

  assert.equal(agent.busy.value, false)

  assert.match(agent.error.value, new RegExp('未能重新连接'))
})

const startupState: AgentStartupStatus = {
  supported: true,
  enabled: false,
  busy: false,
  mode: 'boot',
  message: '开机后自动启动，无需登录或解锁 Windows。',
  error: '',
}

test('自启动状态读取未完成时连续触发不会叠加请求', async () => {
  const scope = effectScope()
  let calls = 0
  let finish!: (state: AgentStartupStatus) => void
  const startup = scope.run(() =>
    useAgentStartup({
      visible: () => true,
      connected: () => true,
      busy: () => false,
      request: async () => {
        calls++

        return new Promise<AgentStartupStatus>((resolve) => {
          finish = resolve
        })
      },
    }),
  )!

  try {
    for (let index = 0; index < 100; index++) {
      await startup.read()
    }

    assert.equal(calls, 1)

    finish(startupState)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(startup.state.value?.supported, true)
  } finally {
    scope.stop()
  }
})

test('自启动已开启但服务启动失败时可直接重试，不先关闭已启用开关', async () => {
  const payloads: unknown[] = []
  const scope = effectScope()
  const startup = scope.run(() =>
    useAgentStartup({
      visible: () => true,
      connected: () => true,
      busy: () => false,
      request: async (action, payload) => {
        if (action === 'device.setStartup') {
          payloads.push(payload)

          return { ...startupState, enabled: true }
        }

        return { ...startupState, enabled: true, error: '网页服务启动失败' }
      },
    }),
  )!

  try {
    await nextTick()

    assert.equal(startup.state.value?.enabled, true)

    await startup.retry()

    assert.deepEqual(payloads, [{ enabled: true }])

    assert.equal(startup.state.value?.enabled, true)

    assert.equal(startup.error.value, '')
  } finally {
    scope.stop()
  }
})

test('自启动开关等待系统确认，关闭弹窗忽略迟到结果', async (context) => {
  const connected = ref(true)
  const visible = ref(true)
  let finish!: (value: AgentStartupStatus) => void
  const calls: string[] = []
  const scope = effectScope()
  const startup = scope.run(() =>
    useAgentStartup({
      connected: () => connected.value,
      visible: () => visible.value,
      busy: () => false,
      request: async (action, payload) => {
        calls.push(action)

        if (action === 'device.setStartup') {
          assert.deepEqual(payload, { enabled: true })

          return new Promise<AgentStartupStatus>((resolve) => {
            finish = resolve
          })
        }

        return { ...startupState }
      },
    }),
  )!

  context.after(() => scope.stop())

  await nextTick()

  assert.equal(startup.state.value?.enabled, false)
  const pending = startup.toggle()

  await startup.toggle()

  assert.equal(startup.state.value?.busy, true)

  assert.equal(startup.state.value?.enabled, false)

  assert.deepEqual(calls, ['device.startupStatus', 'device.setStartup'])

  visible.value = false

  await nextTick()

  finish({ ...startupState, enabled: true })

  await pending

  assert.equal(startup.state.value, null)

  connected.value = false

  visible.value = true

  await nextTick()

  assert.equal(startup.state.value, null)
})

test('自启动查询失败保持未知态，支持重新读取，修改失败不显示成功', async (context) => {
  const scope = effectScope()
  let failing = true
  const startup = scope.run(() =>
    useAgentStartup({
      connected: () => true,
      visible: () => true,
      busy: () => false,
      request: async (action) => {
        if (failing || action === 'device.setStartup') {
          throw new Error('系统拒绝修改，请检查电脑权限')
        }

        return { ...startupState }
      },
    }),
  )!

  context.after(() => scope.stop())

  await nextTick()

  assert.equal(startup.state.value, null)

  assert.match(startup.error.value, new RegExp('系统拒绝'))

  failing = false

  await startup.read()

  assert.equal(startup.state.value?.enabled, false)

  await startup.toggle()

  assert.equal(startup.state.value, null)

  assert.match(startup.error.value, new RegExp('系统拒绝'))
})
