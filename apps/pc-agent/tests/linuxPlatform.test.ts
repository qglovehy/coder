import assert from 'node:assert/strict'
import test from 'node:test'
import { AgentStartup } from '../src/services/AgentStartup'
import { AgentRestart } from '../src/services/AgentRestart'
import { Uninstaller } from '../src/services/Uninstaller'
import { AgentGateway } from '../src/websocket/AgentGateway'
import {
  localConfigurationStatus,
  openLocalConfiguration,
} from '../src/services/LocalConfiguration'

test('Linux 保留网页卸载，无 systemd 时给出自启动不可用状态', async () => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!

  Object.defineProperty(process, 'platform', { ...original, value: 'linux' })

  try {
    const configuration = localConfigurationStatus()

    assert.equal(configuration.desktopAvailable, false)

    assert.ok(configuration.configurationDirectory)

    await assert.rejects(openLocalConfiguration(), new RegExp('SSH'))

    const startup = new AgentStartup(async (action) => {
      assert.equal(action, 'status')

      return JSON.stringify({
        supported: false,
        enabled: false,
        mode: 'boot',
        busy: false,
        error: '',
        message: '当前 Linux 环境没有运行 systemd',
      })
    }, 'linux')
    const status = await startup.status()

    assert.equal(status.supported, false)

    assert.equal(status.enabled, false)

    assert.match(status.message!, new RegExp('systemd'))

    await assert.rejects(startup.set(true), new RegExp('systemd'))

    const uninstaller = new Uninstaller(
      async () => assert.fail('must not prepare desktop uninstaller'),
      async () => ({ url: '/__coder/uninstall/#' + 'a'.repeat(64) }),
    )

    assert.deepEqual(await uninstaller.open(), {
      url: '/__coder/uninstall/#' + 'a'.repeat(64),
    })
  } finally {
    Object.defineProperty(process, 'platform', original)
  }
})

test('Linux 托管重启合并请求，由 systemd 接管，不另建独立代理', async () => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!

  Object.defineProperty(process, 'platform', { ...original, value: 'linux' })

  try {
    let attempts = 0
    const environment = { CODER_SYSTEMD_UNIT: 'coder.service' }
    const restart = new AgentRestart(
      async () => assert.fail('systemd must own shutdown'),
      environment,
      undefined,
      async (_workspace, received) => {
        assert.equal(received, environment)

        attempts++

        return true
      },
    )
    const first = restart.restart()

    assert.equal(restart.restart(), first)

    assert.deepEqual(await first, { restarting: true })

    assert.equal(attempts, 1)
  } finally {
    Object.defineProperty(process, 'platform', original)
  }
})

test('Linux 托管重启准备失败保留当前代理，允许再次尝试', async () => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!

  Object.defineProperty(process, 'platform', { ...original, value: 'linux' })

  try {
    let attempts = 0
    const restart = new AgentRestart(
      async () => assert.fail('failed preparation must keep the agent running'),
      {},
      undefined,
      async () => {
        attempts++

        if (attempts === 1) {
          throw new Error('systemd user bus unavailable')
        }

        return true
      },
    )

    await assert.rejects(restart.restart(), new RegExp('user bus unavailable'))

    assert.deepEqual(await restart.restart(), { restarting: true })

    assert.equal(attempts, 2)
  } finally {
    Object.defineProperty(process, 'platform', original)
  }
})

test('Linux 仅显式公网模式开放主代理，托管子代理保持回环监听', async () => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!
  const publicMode = process.env.CODER_LINUX_PUBLIC
  const managed = process.env.AGENT_MANAGED_CHILD

  Object.defineProperty(process, 'platform', { ...original, value: 'linux' })

  try {
    for (const [mode, child, address] of [
      ['0', '0', '127.0.0.1'],
      ['1', '0', '0.0.0.0'],
      ['1', '1', '127.0.0.1'],
    ]) {
      process.env.CODER_LINUX_PUBLIC = mode

      process.env.AGENT_MANAGED_CHILD = child
      const gateway = new AgentGateway(0, 'fixture-only')

      try {
        await gateway.ready()
        const listener = gateway as unknown as {
          server: { address: () => { address: string } }
        }

        assert.equal(listener.server.address().address, address)
      } finally {
        gateway.close()
      }
    }
  } finally {
    Object.defineProperty(process, 'platform', original)

    for (const [name, value] of [
      ['CODER_LINUX_PUBLIC', publicMode],
      ['AGENT_MANAGED_CHILD', managed],
    ]) {
      if (value === undefined) {
        delete process.env[name!]
      } else {
        process.env[name!] = value
      }
    }
  }
})
