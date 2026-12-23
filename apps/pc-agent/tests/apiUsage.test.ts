import assert from 'node:assert/strict'
import test from 'node:test'
import { readApiUsage } from '../src/api/usage'
import type { StoredApiConnection } from '../src/api/ApiConnectionStore'
import { ApiConnectionStore } from '../src/api/ApiConnectionStore'
import { ApiConnections } from '../src/api/ApiConnections'
import { AgentGateway } from '../src/websocket/AgentGateway'
import { ProviderGateway } from '../src/websocket/ProviderGateway'
import { RemoteCliConnection } from '../src/websocket/RemoteCliConnection'
import type { RemoteUsage } from '@coder/protocol/remote'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const connection: StoredApiConnection = {
  id: 'api-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  name: 'Fixture',
  type: 'codex',
  baseUrl: 'https://billing.example.com/v1',
  model: 'gpt-test',
  apiKey: 'fixture-key-never-real',
}
const token = {
  object: 'token_usage',
  total_granted: 5000000,
  total_used: 342426,
  total_available: 4657574,
  unlimited_quota: false,
  expires_at: 0,
}
const settings = {
  quota_per_unit: 500000,
  quota_display_type: 'CNY',
  usd_exchange_rate: 1,
}

/** 创建只读接口响应，不包含真实密钥和模型调用。
 * @param data 接口 JSON。
 */
function json(data: unknown) {
  return new Response(JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json' },
  })
}

test('Key 用量使用真实站点单位换算，账户未开放时不伪装为钱包余额或 token 数', async () => {
  const requests: string[] = []
  const result = await readApiUsage(connection, async (input, options) => {
    const url = String(input)

    requests.push(url)

    assert.equal(options?.redirect, 'error')

    assert.equal(options?.method, 'GET')

    if (url.endsWith('/api/usage/token/')) {
      assert.deepEqual(options?.headers, {
        Authorization: 'Bearer ' + connection.apiKey,
      })

      return json({
        code: true,
        data: {
          ...token,
          name: connection.apiKey,
          model_limits: { secret: connection.apiKey },
        },
      })
    }

    assert.deepEqual(options?.headers, {})

    return json({ success: true, data: settings })
  })

  assert.deepEqual(requests, [
    'https://billing.example.com/api/usage/token/',
    'https://billing.example.com/api/status',
  ])

  assert.equal(result.apiUsage?.unit, 'CNY')

  assert.equal(result.apiUsage?.total, 10)

  const used = result.apiUsage?.used

  assert.ok(typeof used === 'number' && Math.abs(used - 0.684852) < 1e-12)

  assert.ok(Math.abs(result.apiUsage!.remaining! - 9.315148) < 1e-12)

  assert.equal(result.apiUsage?.account, undefined)

  assert.equal(result.balances, undefined)

  assert.equal(JSON.stringify(result).includes(connection.apiKey), false)
})

test('无限 Key 额度与真实账户余额分开，负余额不钳制为零；USD 不应用 CNY 汇率', async () => {
  const result = await readApiUsage(connection, async (url) =>
    String(url).endsWith('/api/status')
      ? json({
          data: {
            ...settings,
            quota_display_type: 'USD',
            usd_exchange_rate: 99,
          },
        })
      : json({
          code: true,
          data: {
            ...token,
            unlimited_quota: true,
            user_quota: { total_used: 1000000, total_available: -50000 },
          },
        }),
  )

  assert.equal(result.apiUsage?.unit, 'USD')

  assert.equal(result.apiUsage?.total, null)

  assert.equal(result.apiUsage?.remaining, null)

  assert.equal(result.apiUsage?.unlimited, true)

  assert.deepEqual(result.apiUsage?.account, { used: 2, remaining: -0.1 })
})

for (const metadata of [
  undefined,
  {},
  { ...settings, quota_display_type: 'TOKENS' },
  { ...settings, usd_exchange_rate: 0 },
  { ...settings, quota_per_unit: 0 },
  { ...settings, quota_per_unit: 1e-309 },
]) {
  test(
    '站点倍率未知、失败或异常时保留原始额度单位：' + JSON.stringify(metadata),
    async () => {
      const result = await readApiUsage(connection, async (url) => {
        if (String(url).endsWith('/api/status')) {
          if (!metadata) {
            throw new Error('fixture metadata failure')
          }

          return json({ data: metadata })
        }

        return json({ code: true, data: token })
      })

      assert.equal(result.apiUsage?.unit, 'quota')

      assert.equal(result.apiUsage?.used, token.total_used)

      assert.equal(result.apiUsage?.remaining, token.total_available)

      assert.equal(result.unavailableReason, undefined)
    },
  )
}

for (const status of [401, 403, 404, 429, 500]) {
  test(
    '服务商错误显示真实失败类型且不返回响应正文和密钥：' + status,
    async () => {
      const result = await readApiUsage(
        connection,
        async () => new Response(connection.apiKey, { status }),
      )

      assert.equal(result.apiUsage, undefined)

      assert.ok(result.unavailableReason)

      assert.equal(JSON.stringify(result).includes(connection.apiKey), false)

      assert.match(
        result.unavailableReason!,
        status === 401 || status === 403
          ? new RegExp('无效|无权')
          : status === 404
            ? new RegExp('未提供')
            : new RegExp('失败'),
      )
    },
  )
}

for (const data of [
  null,
  { ...token, total_used: null },
  { ...token, total_available: true },
  { ...token, total_used: -1 },
  { ...token, total_granted: Number.MAX_SAFE_INTEGER + 1 },
  { ...token, unlimited_quota: 'false' },
  { ...token, expires_at: -1 },
]) {
  test(
    '缺失和非法数值不会被显示成可用额度：' + JSON.stringify(data),
    async () => {
      const result = await readApiUsage(connection, async () =>
        json({ code: true, data }),
      )

      assert.equal(result.apiUsage, undefined)

      assert.match(result.unavailableReason!, new RegExp('未返回可识别'))
    },
  )
}

test('网络、HTML、超大响应和非法地址均安全失败，支持自托管前缀路径', async () => {
  for (const response of [
    () => {
      throw new Error(connection.apiKey)
    },
    () => new Response('<html>console</html>'),
    () => new Response('x'.repeat(512 * 1024 + 1)),
  ]) {
    const result = await readApiUsage(connection, async () => response())

    assert.equal(result.apiUsage, undefined)

    assert.ok(result.unavailableReason)

    assert.equal(JSON.stringify(result).includes(connection.apiKey), false)
  }

  await readApiUsage(
    { ...connection, baseUrl: 'https://billing.example.com/proxy/v1' },
    async (url) => {
      assert.ok(
        String(url).startsWith('https://billing.example.com/proxy/api/'),
      )

      return String(url).endsWith('/api/status')
        ? json({ data: settings })
        : json({ code: true, data: token })
    },
  )

  const invalid = await readApiUsage(
    { ...connection, baseUrl: 'http://remote.example.com' },
    async () => assert.fail('非法地址不能发送 Key'),
  )

  assert.match(invalid.unavailableReason!, new RegExp('地址无效'))
})

test('自定义接口可读取 Sub2API 美元额度', async () => {
  const cases = [
    [connection.baseUrl, '/v1/usage', 'https://billing.example.com/v1/usage'],
    [
      connection.baseUrl,
      'https://billing.example.com/v1/usage',
      'https://billing.example.com/v1/usage',
    ],
    [
      'https://api.example.com/v1',
      '/v1/usage',
      'https://api.example.com/v1/usage',
    ],
  ] satisfies [
    baseUrl: string,
    usageUrl: string | undefined,
    endpoint: string,
  ][]

  for (const [baseUrl, usageUrl, endpoint] of cases) {
    const calls: string[] = []
    const result = await readApiUsage(
      { ...connection, baseUrl, usageUrl },
      async (url, options) => {
        calls.push(String(url))

        assert.equal(options?.method, 'GET')

        assert.equal(options?.redirect, 'error')

        assert.deepEqual(options?.headers, {
          Authorization: 'Bearer ' + connection.apiKey,
        })

        return json({
          mode: 'quota_limited',
          quota: { limit: 10, used: 0.684852, remaining: 9.315148 },
          expires_at: '2030-01-01T00:00:00Z',
          rate_limits: [
            {
              window: '5h',
              limit: 2,
              used: 0.5,
              reset_at: '2030-01-01T05:00:00Z',
            },
          ],
        })
      },
    )

    assert.deepEqual(calls, [endpoint])

    assert.equal(result.unavailableReason, undefined)

    assert.deepEqual(result.apiUsage, {
      unit: 'USD',
      total: 10,
      used: 0.684852,
      remaining: 9.315148,
      unlimited: false,
      expiresAt: 1893456000,
      windows: [
        {
          name: 'Key 5 小时额度',
          used: 0.5,
          total: 2,
          remaining: 1.5,
          resetsAt: 1893474000,
        },
      ],
    })
  }
})

test('Sub2API 钱包、套餐、Key 额度各自保留，未知消耗不冒充零或钱包累计消耗', async () => {
  const wallet = await readApiUsage(
    { ...connection, usageUrl: '/v1/usage' },
    async () => json({ mode: 'unlimited', balance: -0.5, rate_limits: null }),
  )

  assert.deepEqual(wallet.apiUsage, {
    unit: 'USD',
    total: null,
    used: null,
    remaining: null,
    unlimited: true,
    expiresAt: null,
    account: { remaining: -0.5 },
  })
  const subscription = await readApiUsage(
    { ...connection, usageUrl: '/v1/usage' },
    async () =>
      json({
        mode: 'subscription',
        usage: { total: { actual_cost: 2.5 } },
        subscription: {
          daily_limit_usd: 5,
          daily_usage_usd: 2,
          weekly_limit_usd: 20,
          weekly_usage_usd: 8,
          monthly_limit_usd: 0,
        },
      }),
  )

  assert.equal(subscription.apiUsage?.used, 2.5)

  assert.equal(subscription.apiUsage?.remaining, null)

  assert.equal(subscription.apiUsage?.account, undefined)

  assert.deepEqual(subscription.apiUsage?.windows, [
    { name: '套餐日额度', used: 2, total: 5, remaining: 3, resetsAt: null },
    { name: '套餐周额度', used: 8, total: 20, remaining: 12, resetsAt: null },
  ])
  const overspent = await readApiUsage(
    { ...connection, usageUrl: '/v1/usage' },
    async () =>
      json({
        mode: 'quota_limited',
        quota: { limit: 1, used: 2, remaining: -1 },
      }),
  )

  assert.equal(overspent.apiUsage?.remaining, -1)
})

test('自定义接口也能解析 New API，保留站点声明的单位', async () => {
  const calls: string[] = []
  const result = await readApiUsage(
    { ...connection, usageUrl: '/custom/usage' },
    async (url) => {
      calls.push(String(url))

      return String(url).endsWith('/api/status')
        ? json({ data: settings })
        : json({ code: true, data: token })
    },
  )

  assert.deepEqual(calls, [
    'https://billing.example.com/custom/usage',
    'https://billing.example.com/api/status',
  ])

  assert.equal(result.apiUsage?.unit, 'CNY')
})

test('非法额度地址不发送请求，异常或未知响应不显示伪造余额', async () => {
  for (const usageUrl of [
    'https://other.example.com/v1/usage',
    '//other.example.com/usage',
    '/v1/usage?key=secret',
  ]) {
    const result = await readApiUsage({ ...connection, usageUrl }, async () =>
      assert.fail('不能向非法地址发送 Key'),
    )

    assert.match(result.unavailableReason!, new RegExp('额度查询接口'))
  }

  for (const data of [
    {},
    { mode: 'unlimited' },
    { mode: 'unlimited', balance: '10' },
    { mode: 'quota_limited', quota: { limit: 1, used: null, remaining: 1 } },
    { mode: 'quota_limited', quota: { limit: 1, used: -1, remaining: 1 } },
    { mode: 'unlimited', balance: 1, usage: { total: { actual_cost: true } } },
    { mode: 'unlimited', balance: 1, expires_at: 'invalid' },
    {
      mode: 'subscription',
      subscription: { daily_limit_usd: 1, daily_usage_usd: null },
    },
    { mode: 'unlimited', balance: 1, rate_limits: [{}] },
    {
      mode: 'unlimited',
      balance: 1,
      rate_limits: [{ window: '__proto__', used: 0, limit: 1 }],
    },
    { mode: 'unlimited', balance: 1, rate_limits: {} },
    { success: false, data: { mode: 'unlimited', balance: 1 } },
  ]) {
    const result = await readApiUsage(
      { ...connection, usageUrl: '/v1/usage' },
      async () => json(data),
    )

    assert.equal(result.apiUsage, undefined)

    assert.match(result.unavailableReason!, new RegExp('未返回可识别'))
  }
})

test('认证网关按当前 Key 查询并合并刷新，隔离订阅额度事件和重置，切换后迟到响应不能覆盖', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-api-usage-'))
  const store = new ApiConnectionStore(join(root, 'api-connections.json'))
  const saved = store.save({ ...connection, id: undefined, revision: 0 })
  const second = store.save({
    ...connection,
    id: undefined,
    type: 'deepseek',
    model: 'deepseek-test',
    name: 'Second',
    baseUrl: 'https://second.example.com',
    apiKey: 'fixture-second-key',
    usageUrl: '/v1/usage',
    revision: saved.revision,
  })
  const local = store.save({
    kind: 'local',
    localProtocol: 'chat_completions',
    name: '本地 Qwen',
    type: 'codex',
    model: 'qwen3.5:4b',
    baseUrl: 'http://127.0.0.1:11434/v1',
    revision: second.revision,
  })
  const service = new ApiConnections(
    { CODER_CONFIG_DIR: root },
    'fixture-token',
    8787,
    store,
  )
  const upstream = new AgentGateway(0, 'fixture-token')

  upstream.listen(async (message) => {
    assert.notEqual(message.action, 'usage.read')

    assert.notEqual(message.action, 'usage.reset')

    return {
      cliProvider:
        (message.payload as { cliProvider?: string })?.cliProvider || 'codex',
      online: true,
      capabilities: ['usage.reset'],
    }
  })

  await upstream.ready()

  context.mock.method(
    service,
    'ensure',
    async () => 'ws://127.0.0.1:' + upstream.port,
  )

  let calls = 0
  let finish!: () => void
  let started!: () => void
  const inFlight = new Promise<void>((resolve) => {
    started = resolve
  })
  const waiting = new Promise<void>((resolve) => {
    finish = resolve
  })

  const fetchMock = context.mock.method(
    globalThis,
    'fetch',
    async (url: string, options?: RequestInit) => {
      if (url.endsWith('/api/status')) {
        return json({ data: settings })
      }

      calls++

      const isSecond = new URL(url).hostname === 'second.example.com'

      assert.equal(
        new URL(url).pathname,
        isSecond ? '/v1/usage' : '/api/usage/token/',
      )

      assert.deepEqual(options?.headers, {
        Authorization:
          'Bearer ' + (isSecond ? 'fixture-second-key' : connection.apiKey),
      })

      started()

      await waiting

      if (isSecond) {
        return json({
          mode: 'quota_limited',
          quota: { limit: 0.001, used: 0.0002, remaining: 0.0008 },
        })
      }

      return json({
        code: true,
        data: token,
      })
    },
  )
  const gateway = new ProviderGateway(
    0,
    'fixture-token',
    'codex',
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    service,
  )

  gateway.listen((message, client) =>
    gateway.handle(message, client, async () => ({
      online: true,
      capabilities: [],
    })),
  )

  await gateway.ready()
  const remote = new RemoteCliConnection(
    'ws://127.0.0.1:' + gateway.port,
    'fixture-token',
    'codex',
  )

  context.after(async () => {
    finish()

    remote.close()

    gateway.close()

    upstream.close()

    await service.waitForExit()

    rmSync(root, { recursive: true, force: true })
  })

  await remote.open()
  const status = (await remote.request('device.switchCli', {
    cliProvider: saved.id,
  })) as { capabilities: string[] }

  assert.ok(status.capabilities.includes('usage.read'))

  assert.equal(status.capabilities.includes('usage.reset'), false)

  await assert.rejects(
    remote.request('usage.reset', {}),
    new RegExp('不支持重置'),
  )
  const pending = remote.request('usage.read', {})
  const secondRead = remote.request('usage.read', {})
  const failures = Promise.all([
    assert.rejects(pending, new RegExp('CLI 已切换')),
    assert.rejects(secondRead, new RegExp('CLI 已切换')),
  ])

  await inFlight

  await new Promise((resolve) => setTimeout(resolve, 30))

  assert.equal(calls, 1)

  let pushed = false

  remote.on('event', (event) => {
    if (event.action === 'usage.updated') {
      pushed = true
    }
  })

  upstream.broadcast('usage.updated', {
    buckets: [{ id: 'native-account' }],
    fetchedAt: Date.now(),
  })

  await new Promise((resolve) => setTimeout(resolve, 30))

  assert.equal(pushed, false)

  await remote.request('device.switchCli', { cliProvider: second.id })

  finish()

  await failures

  assert.equal(calls, 1)

  const current = (await remote.request('usage.read', {})) as RemoteUsage

  assert.equal(current.apiUsage?.remaining, 0.0008)

  assert.equal(current.apiUsage?.used, 0.0002)

  assert.equal(current.buckets.length, 0)

  assert.equal(JSON.stringify(current).includes('fixture-second-key'), false)

  await remote.request('device.switchCli', { cliProvider: saved.id })

  const previous = (await remote.request('usage.read', {})) as RemoteUsage

  assert.equal(previous.apiUsage?.remaining, 9.315148)

  assert.equal(previous.apiUsage?.used, 0.684852)

  assert.equal(calls, 3)

  await remote.request('device.switchCli', { cliProvider: local.id })
  const previousFetches = fetchMock.mock.callCount()

  const localUsage = (await remote.request('usage.read', {})) as RemoteUsage

  assert.equal(localUsage.localModel, true)

  assert.equal(localUsage.apiUsage?.unlimited, true)

  assert.equal(localUsage.unavailableReason, undefined)

  assert.equal(fetchMock.mock.callCount(), previousFetches)
})
