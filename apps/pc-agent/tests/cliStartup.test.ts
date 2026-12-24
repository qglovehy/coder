import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import type { WebSocket } from 'ws'
import type { BuiltinCliProvider } from '@coder/protocol/apiConnections'
import { CliStartup } from '../src/services/CliStartup'
import { ProjectRegistry } from '../src/project/ProjectRegistry'
import type { AgentClient } from '../src/websocket/AgentGateway'
import { ProviderGateway } from '../src/websocket/ProviderGateway'
import type { CliUpdateStatus } from '@coder/protocol/cliUpdates'

test('Linux 默认启动 Codex 1，预启动名单至少保留一个 CLI', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-cli-startup-'))
  const file = join(directory, 'cli-startup.json')
  const available: BuiltinCliProvider[] = ['codex', 'codex2', 'codex3']
  const settings = new CliStartup(file, available)

  context.after(() => rmSync(directory, { recursive: true, force: true }))

  assert.deepEqual(settings.selected(), ['codex'])

  assert.deepEqual(settings.save(available, ['codex3', 'codex2']).providers, [
    'codex2',
    'codex3',
  ])

  assert.deepEqual(new CliStartup(file, available).selected(), [
    'codex2',
    'codex3',
  ])

  assert.throws(
    () => settings.save(available, ['claude']),
    new RegExp('当前服务器可用'),
  )

  assert.deepEqual(settings.selected(), ['codex2', 'codex3'])

  assert.throws(() => settings.save(available, []), new RegExp('至少保留'))

  writeFileSync(file, '[]')

  assert.deepEqual(new CliStartup(file, available).selected(), ['codex'])

  writeFileSync(file, '{}')

  assert.throws(
    () => settings.selected(),
    new RegExp('无法读取 CLI 预启动设置'),
  )

  assert.deepEqual(settings.save(available, ['codex']).providers, ['codex'])
})

test('Linux 后台读取保持接入休眠，主动选择只启动目标并在随后同步历史', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-cli-gateway-'))
  const upstream = new ProviderGateway(0, 'cli-startup-fixture', 'codex2', {})
  const upstreamActions: string[] = []
  let busy = false

  upstream.listen((message, client) =>
    upstream.handle(message, client, async (request) => {
      upstreamActions.push(request.action)

      if (request.action === 'device.status') {
        return { online: true, apiBusy: busy }
      }

      return request.action === 'thread.archiveList'
        ? { threads: [], nextCursor: null }
        : []
    }),
  )

  context.after(() => upstream.close())

  await upstream.ready()

  const running = new Set<BuiltinCliProvider>()
  const gateway = new ProviderGateway(
    0,
    'cli-startup-fixture',
    'codex',
    { codex2: 'ws://127.0.0.1:' + upstream.port, codex3: 'ws://127.0.0.1:1' },
    (provider, start) => {
      assert.ok(provider === 'codex2' || provider === 'codex3')

      if (start !== false) {
        assert.equal(provider, 'codex2')

        running.add(provider)
      }

      return running.has(provider) ? '' : '尚未启动'
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      settings: new CliStartup(join(directory, 'cli-startup.json'), [
        'codex',
        'codex2',
        'codex3',
      ]),
      isDormant: (provider) => !running.has(provider as BuiltinCliProvider),
      isRunning: (provider) => running.has(provider),
      stop: async (provider) => {
        running.delete(provider)
      },
      startLocal: async () => {
        running.add('codex')
      },
    },
  )
  const registry = new ProjectRegistry([], join(directory, 'projects.json'))
  const client: AgentClient = {
    socket: new EventEmitter() as WebSocket,
    authenticated: true,
    threads: new Set(),
    alive: true,
  }

  context.after(() => {
    gateway.close()

    rmSync(directory, { recursive: true, force: true })
  })

  /** 调用与已认证 WebSocket 共用的网关处理器。
   * @param action 经过认证网关路由的命令。
   * @param payload 模拟客户端提交的数据。
   */
  async function request(action: string, payload: object = {}) {
    return gateway.handle(
      { version: 1, type: 'request', action, payload },
      client,
      async () => ({
        online: running.has('codex'),
        capabilities: ['settings.status', 'auth.status'],
      }),
    )
  }

  gateway.enableWorkspace(registry, join(directory, 'workspace'), async () =>
    assert.fail('后台扫描拉起了主 Codex'),
  )

  // 等插件宿主完成初始化，避免退出钩子删除仍在创建的测试目录。
  await request('plugins.list')

  const status = (await request('device.status')) as { dormant?: boolean }

  assert.equal(status.dormant, true)

  const tools = (await request('cli.updateStatus')) as CliUpdateStatus[]

  assert.equal(
    tools.find(({ provider }) => provider === 'codex')?.accessSupported,
    true,
  )

  assert.equal(
    tools.find(({ provider }) => provider === 'claude')?.accessSupported,
    false,
  )

  assert.deepEqual(
    await request('device.modelCatalog'),
    ['codex', 'codex2', 'codex3'].map((provider) => ({
      provider,
      models: [],
      dormant: true,
    })),
  )

  assert.deepEqual(await request('device.cliActivity'), {
    authentication: {},
    logoutProviders: [],
    running: [],
  })

  await request('project.list')

  await request('settings.status')

  await request('device.setCliStartup', { providers: ['codex2'] })

  assert.equal(
    (
      (await request('device.switchCli', {
        cliProvider: 'codex2',
        activate: false,
      })) as { dormant?: boolean }
    ).dormant,
    true,
  )

  assert.deepEqual([...running], [])

  assert.equal(upstreamActions.length, 0)

  assert.equal(
    (
      (await request('device.switchCli', { cliProvider: 'codex2' })) as {
        online?: boolean
      }
    ).online,
    true,
  )

  assert.deepEqual([...running], ['codex2'])

  await request('project.list')

  assert.ok(upstreamActions.includes('project.catalog'))

  assert.equal(
    (
      (await request('device.switchCli', { cliProvider: 'codex' })) as {
        online?: boolean
      }
    ).online,
    true,
  )

  assert.deepEqual([...running], ['codex2', 'codex'])

  await assert.rejects(
    request('device.setCliRunning', { provider: 'codex', enabled: false }),
    new RegExp('正在使用'),
  )

  busy = true

  await assert.rejects(
    request('device.setCliRunning', { provider: 'codex2', enabled: false }),
    new RegExp('请先结束'),
  )

  busy = false

  await request('device.setCliRunning', { provider: 'codex2', enabled: false })

  assert.deepEqual([...running], ['codex'])

  await request('device.modelCatalog')

  await request('device.cliActivity')

  await request('project.list', { forceReload: true })

  assert.deepEqual([...running], ['codex'])

  await request('device.setCliRunning', { provider: 'codex2', enabled: true })

  await request('device.switchCli', { cliProvider: 'codex2' })

  await request('device.setCliRunning', { provider: 'codex', enabled: false })

  assert.deepEqual([...running], ['codex2'])

  await assert.rejects(
    request('device.setCliRunning', { provider: 'codex2', enabled: false }),
    new RegExp('正在使用'),
  )

  await request('device.switchCli', { cliProvider: 'codex', activate: false })

  await assert.rejects(
    request('device.setCliRunning', { provider: 'codex2', enabled: false }),
    new RegExp('至少保留'),
  )
})
