import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ManagedCliService } from '../src/services/ManagedCliService'
import {
  managedCliServices,
  managedCliStarter,
} from '../src/services/ManagedCliServices'

test('所有内置子代理并行启动，不等待前一个就绪，重复请求合并', async () => {
  const calls: string[] = []
  const services = new Map()
  let finish!: () => void
  const readiness = new Promise<void>((resolve) => {
    finish = resolve
  })
  const providers = ['deepseek', 'codex2', 'codex3', 'grok'] as const

  for (const provider of providers) {
    let ready = false

    services.set(provider, {
      start: async () => {
        calls.push(provider)

        await readiness

        ready = true
      },
      unavailable: () => (ready ? '' : 'not started'),
    })
  }
  const ensure = managedCliStarter(services)

  assert.deepEqual(calls, [])

  assert.equal(await ensure('deepseek', false), 'not started')

  assert.deepEqual(calls, [])

  const starting = providers.map((provider) => ensure(provider))
  const repeated = ensure('deepseek')

  await Promise.resolve()

  assert.deepEqual(calls, providers)

  assert.equal(await ensure('codex3', false), 'not started')

  finish()

  assert.deepEqual(
    await Promise.all(starting),
    providers.map(() => ''),
  )

  assert.equal(await repeated, '')

  assert.equal(await ensure('deepseek'), '')

  assert.deepEqual(calls, providers)
})

test('子服务启动失败清理后允许再次选择，不永久缓存启动错误', async () => {
  let starts = 0
  let stopped = 0
  let ready = false
  const services = new Map()

  services.set('deepseek', {
    start: async () => {
      starts++

      if (starts === 1) {
        throw new Error('cold start failed')
      }

      ready = true
    },
    unavailable: () => (ready ? '' : 'not started'),
    stop: () => stopped++,
    waitForExit: async () => {},
  })
  const ensure = managedCliStarter(services)

  await assert.rejects(ensure('deepseek'), new RegExp('cold start failed'))

  assert.equal(stopped, 1)

  assert.equal(await ensure('deepseek'), '')

  assert.equal(starts, 2)
})

test('一个子服务失败并等待退出时，其他子服务仍能独立就绪', async () => {
  let finishCleanup!: () => void
  const cleanup = new Promise<void>((resolve) => {
    finishCleanup = resolve
  })
  const services = new Map()

  services.set('deepseek', {
    start: async () => {
      throw new Error('startup failed')
    },
    unavailable: () => 'not started',
    stop: () => {},
    waitForExit: () => cleanup,
  })

  services.set('codex3', {
    start: async () => {},
    unavailable: () => '',
  })
  const ensure = managedCliStarter(services)
  const failed = assert.rejects(
    ensure('deepseek'),
    new RegExp('startup failed'),
  )

  try {
    assert.equal(await ensure('codex3'), '')
  } finally {
    finishCleanup()

    await failed
  }
})

test('默认电脑入口包含 Codex2、Codex3 和其他 CLI 的独立服务，不移动公开连接', () => {
  const { services, upstreams } = managedCliServices({}, 'shared-token', 8787)

  assert.deepEqual(
    [...services.keys()],
    ['deepseek', 'codex2', 'codex3', 'grok', 'claude', 'gemini'],
  )

  assert.deepEqual(upstreams, {
    deepseek: 'ws://127.0.0.1:18792',
    codex2: 'ws://127.0.0.1:18793',
    codex3: 'ws://127.0.0.1:18794',
    grok: 'ws://127.0.0.1:18795',
    claude: 'ws://127.0.0.1:18789',
    gemini: 'ws://127.0.0.1:18790',
  })

  assert.equal(
    managedCliServices({ AGENT_MANAGED_CLIS: '0' }, 'shared-token', 8787)
      .services.size,
    0,
  )

  assert.equal(
    managedCliServices({ AGENT_MANAGED_CHILD: '1' }, 'shared-token', 18793)
      .services.size,
    0,
  )

  assert.throws(
    () =>
      managedCliServices(
        { CODEX2_MANAGED_PORT: '18792' },
        'shared-token',
        8787,
      ),
    new RegExp('独立'),
  )

  assert.throws(
    () =>
      managedCliServices(
        { DEEPCODE_MANAGED_PORT: '18793' },
        'shared-token',
        8787,
      ),
    new RegExp('独立'),
  )

  assert.throws(
    () =>
      managedCliServices({ GROK_MANAGED_PORT: '18794' }, 'shared-token', 8787),
    new RegExp('独立'),
  )

  assert.throws(
    () =>
      managedCliServices(
        { DEEPCODE_MANAGED_PORT: '8787' },
        'shared-token',
        8787,
      ),
    new RegExp('独立'),
  )

  assert.throws(
    () =>
      managedCliServices(
        { CODEX3_MANAGED_PORT: '18793' },
        'shared-token',
        8787,
      ),
    new RegExp('独立'),
  )

  assert.throws(
    () =>
      managedCliServices(
        { CODEX3_MANAGED_PORT: '18793' },
        'shared-token',
        8787,
      ),
    new RegExp('独立'),
  )
})

test('独立服务用 IPC 确认启动，父代理关闭时完成清理', async () => {
  const root = mkdtempSync(join(tmpdir(), 'managed-cli-'))
  const service = new ManagedCliService(
    'codex3',
    fileURLToPath(new URL('./fixtures/managed-cli.mjs', import.meta.url)),
    { ...process.env, MANAGED_TEST_DIRECTORY: root },
  )

  try {
    assert.match(service.unavailable(), new RegExp('正在启动'))

    await service.start()

    assert.equal(service.unavailable(), '')

    assert.equal(service.running, true)

    await service.stopAndWait()

    assert.equal(service.running, false)

    assert.equal(service.dormant, true)

    assert.equal(readFileSync(join(root, 'stopped.txt'), 'utf8'), 'stopped')
  } finally {
    service.stop()

    await service.waitForExit()

    rmSync(root, { recursive: true, force: true })
  }
})

test('已就绪子服务退出后再次选择会重新启动，不沿用已完成的启动缓存', async () => {
  const root = mkdtempSync(join(tmpdir(), 'managed-cli-restart-'))
  const service = new ManagedCliService(
    'codex3',
    fileURLToPath(new URL('./fixtures/managed-cli.mjs', import.meta.url)),
    { ...process.env, MANAGED_TEST_DIRECTORY: root },
  )
  const ensure = managedCliStarter(new Map([['codex3', service]]))

  try {
    assert.equal(await ensure('codex3'), '')

    service.stop()

    await service.waitForExit()

    assert.equal(service.exited, true)

    assert.notEqual(await ensure('codex3', false), '')

    assert.equal(service.exited, true)

    assert.deepEqual(await Promise.all([ensure('codex3'), ensure('codex3')]), [
      '',
      '',
    ])

    assert.equal(service.exited, false)
  } finally {
    service.stop()

    await service.waitForExit()

    rmSync(root, { recursive: true, force: true })
  }
})

test('独立服务启动失败明确标记不可用，不能冒认已占用的服务', async () => {
  const service = new ManagedCliService(
    'codex3',
    fileURLToPath(new URL('./fixtures/managed-cli.mjs', import.meta.url)),
    { ...process.env, MANAGED_TEST_FAIL: '1' },
  )

  try {
    await assert.rejects(service.start(), new RegExp('退出'))

    assert.match(service.unavailable(), new RegExp('退出'))
  } finally {
    service.stop()

    await service.waitForExit()
  }
})

test('虚拟机冷启动超过原来的十秒后仍等待真实就绪，不提前终止服务', async () => {
  const service = new ManagedCliService(
    'grok',
    fileURLToPath(new URL('./fixtures/managed-cli.mjs', import.meta.url)),
    { ...process.env, MANAGED_TEST_READY_DELAY_MS: '11000' },
  )

  try {
    await service.start()

    assert.equal(service.unavailable(), '')
  } finally {
    service.stop()

    await service.waitForExit()
  }
})

test('始终未就绪的服务仍按等待上限失败并停止，不能无限等待或误报可用', async () => {
  const service = new ManagedCliService(
    'grok',
    fileURLToPath(new URL('./fixtures/managed-cli.mjs', import.meta.url)),
    { ...process.env, MANAGED_TEST_READY_DELAY_MS: '30000' },
    1000,
  )

  try {
    await assert.rejects(service.start(), new RegExp('状态服务启动超时'))

    await service.waitForExit()

    assert.match(service.unavailable(), new RegExp('状态服务启动超时'))
  } finally {
    service.stop()

    await service.waitForExit()
  }
})
