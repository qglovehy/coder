import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { parseEnv } from 'node:util'
import { WebSocket } from 'ws'
import { createRelay } from '../../relay-server/src/RelayServer.mjs'
import { RelayConfiguration } from '../src/services/RelayConfiguration'
import { ProviderGateway } from '../src/websocket/ProviderGateway'
import { relayConfigurationFromAddress } from '@coder/protocol/relayConfiguration'

const secret = 'test-relay-registration-secret-01234567890123456789'

test(
  '直连查询发现缺失或错误密钥，错误不落盘，补填正确密钥原子保存且重启读取成功',
  { timeout: 15000 },
  async (context) => {
    const directory = mkdtempSync(join(tmpdir(), 'coder-relay-secret-'))
    const file = join(directory, 'remote.json')
    const environmentFile = join(directory, 'agent.env')
    const relay = createRelay({ secret, port: 0 })
    const port = await relay.listen()
    const address = `ws://127.0.0.1:${port}/ws/my-pc`
    const previous = JSON.stringify({
      relayEnabled: true,
      relayUrl: `ws://127.0.0.1:${port}`,
      deviceId: 'my-pc',
      custom: 'keep',
    })
    const oldEnvironment =
      '# keep comment\nAGENT_TOKEN=fixture\nRELAY_SECRET="' +
      'wrong'.repeat(8) +
      '"\n'
    const environment = { RELAY_SECRET: 'wrong'.repeat(8) }
    let saved = 0
    const service = new RelayConfiguration(
      8787,
      environment,
      file,
      () => {},
      2000,
      environmentFile,
      () => {
        saved++
      },
    )

    context.after(async () => {
      service.stop()

      await relay.close()
    })

    writeFileSync(file, previous)

    writeFileSync(environmentFile, oldEnvironment)

    service.start()

    const invalid = await service.inspect()

    assert.equal(invalid.needsSecret, true)

    assert.equal(invalid.address, address)

    assert.match(invalid.error, new RegExp('密钥错误'))

    assert.ok(!JSON.stringify(invalid).includes(environment.RELAY_SECRET))

    await assert.rejects(
      service.save({ address, secret: 'still-wrong'.repeat(4) }),
      new RegExp('密钥错误'),
    )

    assert.equal(readFileSync(file, 'utf8'), previous)

    assert.equal(readFileSync(environmentFile, 'utf8'), oldEnvironment)

    assert.equal(saved, 0)

    const result = await service.save({ address, secret })

    assert.equal(result.connected, true)

    assert.ok(!JSON.stringify(result).includes(secret))

    assert.ok(!readFileSync(file, 'utf8').includes(secret))

    assert.equal(JSON.parse(readFileSync(file, 'utf8')).custom, 'keep')

    const persisted = readFileSync(environmentFile, 'utf8')

    assert.ok(persisted.startsWith('# keep comment\nAGENT_TOKEN=fixture\n'))

    assert.equal(parseEnv(persisted).RELAY_SECRET, secret)

    assert.equal(environment.RELAY_SECRET, secret)

    assert.equal(saved, 1)

    assert.equal((await service.inspect()).needsSecret, false)

    service.stop()

    await new Promise<void>((resolve) => setTimeout(resolve, 30))

    const restarted = new RelayConfiguration(
      8787,
      parseEnv(persisted),
      file,
      () => {},
      2000,
      environmentFile,
    )

    context.after(() => restarted.stop())

    restarted.start()

    const valid = await restarted.inspect()

    assert.equal(valid.needsSecret, false)

    assert.notEqual(valid.instanceId, invalid.instanceId)

    assert.equal((await restarted.save({ address })).connected, true)
  },
)

test('启用中转但缺少密钥可查询输入状态；密钥格式和环境文件写入失败均保留原配置', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-relay-secret-write-'))
  const file = join(directory, 'remote.json')
  const relay = createRelay({ secret, port: 0 })
  const port = await relay.listen()
  const address = `ws://127.0.0.1:${port}/ws/my-pc`
  const previous = JSON.stringify({
    relayEnabled: true,
    relayUrl: `ws://127.0.0.1:${port}`,
    deviceId: 'my-pc',
  })
  const environment: NodeJS.ProcessEnv = {}
  const service = new RelayConfiguration(
    8787,
    environment,
    file,
    () => {},
    2000,
    join(file, 'agent.env'),
  )

  context.after(async () => {
    service.stop()

    await relay.close()
  })

  writeFileSync(file, previous)

  assert.throws(() => service.start(), new RegExp('RELAY_SECRET'))

  assert.equal((await service.inspect()).needsSecret, true)

  for (const value of ['short', secret + '\nOTHER=injected', 123]) {
    await assert.rejects(
      service.save({ address, secret: value }),
      new RegExp('RELAY_SECRET'),
    )
  }

  await assert.rejects(
    service.save({ address, secret }),
    new RegExp('写入权限'),
  )

  assert.equal(readFileSync(file, 'utf8'), previous)

  assert.equal(environment.RELAY_SECRET, undefined)
})

test('连接地址推导地址、端口和标识，拒绝凭据、查询和额外路径', () => {
  assert.deepEqual(
    relayConfigurationFromAddress(' ws://203.0.113.42:8788/ws/my-pc '),
    {
      relayEnabled: true,
      relayUrl: 'ws://203.0.113.42:8788',
      deviceId: 'my-pc',
    },
  )

  assert.equal(
    relayConfigurationFromAddress('wss://relay.example/ws/pc_2/').relayUrl,
    'wss://relay.example',
  )

  assert.equal(
    relayConfigurationFromAddress('WS://Relay.Example:80/ws/PC').relayUrl,
    'ws://relay.example',
  )

  assert.equal(
    relayConfigurationFromAddress('wss://relay.example:443/ws/pc').relayUrl,
    'wss://relay.example',
  )

  const Url = globalThis.URL

  globalThis.URL = function URL() {
    throw new ReferenceError('URL is not defined')
  } as unknown as typeof URL

  try {
    assert.deepEqual(
      relayConfigurationFromAddress('ws://203.0.113.42:8788/ws/my-pc'),
      {
        relayEnabled: true,
        relayUrl: 'ws://203.0.113.42:8788',
        deviceId: 'my-pc',
      },
    )
  } finally {
    globalThis.URL = Url
  }

  for (const address of [
    'http://relay/ws/pc',
    'ws://user:password@relay/ws/pc',
    'ws://relay/ws/pc?secret=secret',
    'ws://relay/ws/pc#fragment',
    'ws://relay/ws/pc/extra',
    'ws://relay/ws/%70c',
    'ws://relay/ws/' + 'a'.repeat(65),
  ]) {
    assert.throws(() => relayConfigurationFromAddress(address))
  }
})

test(
  '认证直连自动配置真实中转并持久化，保留扩展字段，重启后手机与直连都可认证',
  { timeout: 15000 },
  async (context) => {
    const file = join(
      mkdtempSync(join(tmpdir(), 'coder-relay-config-')),
      'remote.json',
    )
    const relay = createRelay({ secret, port: 0 })
    const port = await relay.listen()
    const address = `ws://127.0.0.1:${port}/ws/my-pc`
    const environment = { RELAY_SECRET: secret }
    const gateway: ProviderGateway = new ProviderGateway(
      0,
      'fixture',
      'codex',
      {},
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        save: (value) => service.save(value),
        inspect: () => service.inspect(),
      },
    )

    gateway.listen((message, client) =>
      gateway.handle(message, client, async () => ({ online: false })),
    )

    await gateway.ready()

    // 夹具使用系统分配的公开端口，确保中转可真实转发认证请求。
    const service: RelayConfiguration = new RelayConfiguration(
      gateway.port,
      environment,
      file,
      () => {},
    )
    const sockets: WebSocket[] = []

    context.after(async () => {
      for (const socket of sockets) {
        socket.terminate()
      }

      service.stop()

      gateway.close()

      await relay.close()
    })

    writeFileSync(
      file,
      JSON.stringify({ relayEnabled: false, custom: 'preserved' }),
    )

    const control = new WebSocket(`ws://127.0.0.1:${gateway.port}`)

    sockets.push(control)

    await once(control, 'open')

    /** 发送真实控制接口请求并读取对应结果。
     * @param action 控制动作名称。
     * @param payload 本次动作的参数。
     */
    async function request(action: string, payload: unknown = {}) {
      const response = once(control, 'message')

      control.send(
        JSON.stringify({
          version: 1,
          type: 'request',
          requestId: action,
          action,
          payload,
        }),
      )

      const message = JSON.parse((await response)[0].toString())

      assert.equal(message.error, undefined)

      return message.payload
    }

    await request('device.auth', { token: 'fixture' })

    assert.ok(
      (await request('device.status')).capabilities.includes(
        'device.configureRelay',
      ),
    )

    assert.ok(
      (await request('device.status')).capabilities.includes(
        'device.relaySecret',
      ),
    )

    const result = await request('device.configureRelay', { address })

    assert.deepEqual(result, {
      relayEnabled: true,
      relayUrl: `ws://127.0.0.1:${port}`,
      deviceId: 'my-pc',
      connected: true,
    })

    const relayStatus = await request('device.relayStatus')

    assert.equal(relayStatus.address, address)

    assert.equal(relayStatus.needsSecret, false)

    assert.ok(!JSON.stringify(relayStatus).includes(secret))

    const saved = JSON.parse(readFileSync(file, 'utf8'))

    assert.equal(saved.custom, 'preserved')

    assert.ok(!readFileSync(file, 'utf8').includes(secret))

    // 重复点击复用同一注册，不触发电脑标识冲突。
    assert.deepEqual(await service.save({ address }), result)

    for (const url of [`ws://127.0.0.1:${gateway.port}`, address]) {
      const socket = new WebSocket(url)

      sockets.push(socket)

      await once(socket, 'open')

      const response = once(socket, 'message')

      socket.send(
        JSON.stringify({
          version: 1,
          type: 'request',
          requestId: 'auth',
          action: 'device.auth',
          payload: { token: 'fixture' },
        }),
      )

      assert.equal(
        JSON.parse((await response)[0].toString()).payload.connected,
        true,
      )
    }

    service.stop()

    // 等待服务器清理旧连接，再由已保存配置恢复注册。
    await new Promise<void>((resolve) => setTimeout(resolve, 30))
    const restarted = new RelayConfiguration(
      gateway.port,
      environment,
      file,
      () => {},
    )

    context.after(() => restarted.stop())

    restarted.start()

    assert.deepEqual(await restarted.save({ address }), result)
  },
)

test(
  '缺少密钥、密钥错误、文件写入失败均不保存成功配置',
  { timeout: 15000 },
  async (context) => {
    const directory = mkdtempSync(join(tmpdir(), 'coder-relay-errors-'))
    const file = join(directory, 'remote.json')
    const previous = JSON.stringify({
      relayEnabled: false,
      relayUrl: '',
      deviceId: 'my-pc',
    })
    const relay = createRelay({ secret, port: 0 })
    const port = await relay.listen()
    const address = `ws://127.0.0.1:${port}/ws/my-pc`
    const missing = new RelayConfiguration(8787, {}, file, () => {})
    const wrong = new RelayConfiguration(
      8787,
      { RELAY_SECRET: 'wrong'.repeat(10) },
      file,
      () => {},
    )
    const blocked = new RelayConfiguration(
      8787,
      { RELAY_SECRET: secret },
      join(file, 'remote.json'),
      () => {},
    )

    context.after(async () => {
      missing.stop()

      wrong.stop()

      blocked.stop()

      await relay.close()
    })

    writeFileSync(file, previous)

    await assert.rejects(missing.save({ address }), new RegExp('RELAY_SECRET'))

    await assert.rejects(wrong.save({ address }), new RegExp('密钥错误'))

    await assert.rejects(blocked.save({ address }))

    assert.equal(readFileSync(file, 'utf8'), previous)

    assert.equal(existsSync(join(file, 'remote.json')), false)
  },
)

test('并发提交拒绝覆盖，关闭取消注册等待且不落盘', async (context) => {
  const file = join(
    mkdtempSync(join(tmpdir(), 'coder-relay-stop-')),
    'remote.json',
  )
  const relay = new RelayConfiguration(
    8787,
    { RELAY_SECRET: secret },
    file,
    () => {},
  )

  context.after(() => relay.stop())

  const pending = relay.save({ address: 'ws://127.0.0.1:1/ws/my-pc' })

  await assert.rejects(
    relay.save({ address: 'ws://127.0.0.1:1/ws/other-pc' }),
    new RegExp('正在处理'),
  )

  relay.stop()

  await assert.rejects(pending, new RegExp('已关闭'))

  assert.equal(existsSync(file), false)
})

test('自动配置接口在认证前拒绝请求，错误口令不能写入配置', async (context) => {
  const file = join(
    mkdtempSync(join(tmpdir(), 'coder-relay-auth-')),
    'remote.json',
  )
  const service = new RelayConfiguration(
    8787,
    { RELAY_SECRET: secret },
    file,
    () => {},
  )
  const gateway = new ProviderGateway(
    0,
    'fixture',
    'codex',
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    service,
  )

  gateway.listen((message, client) =>
    gateway.handle(message, client, async () => ({})),
  )

  await gateway.ready()

  const socket = new WebSocket(`ws://127.0.0.1:${gateway.port}`)

  context.after(() => {
    socket.terminate()

    gateway.close()

    service.stop()
  })

  await once(socket, 'open')

  const response = once(socket, 'message')

  socket.send(
    JSON.stringify({
      version: 1,
      type: 'request',
      requestId: 'configure',
      action: 'device.configureRelay',
      payload: { address: 'ws://127.0.0.1:8788/ws/my-pc' },
    }),
  )

  assert.match(
    JSON.parse((await response)[0].toString()).error.message,
    new RegExp('口令'),
  )

  assert.equal(existsSync(file), false)
})
