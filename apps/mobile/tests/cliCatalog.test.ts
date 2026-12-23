import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, nextTick, reactive, ref } from 'vue'
import { useCliCatalog } from '../src/composables/useCliCatalog'
import type { CliProvider } from '../src/services/cliProfiles'
import type { RemoteCliAuthentication } from '../src/types/protocol'

/** 创建独立的目录协调器，使用可控制的请求与连接生命周期。
 * @param refreshAuthentication 当前接入授权不一致时执行的复核。
 */
function fixture(refreshAuthentication?: () => Promise<unknown>) {
  const context = reactive({
    revision: 0,
    connected: true,
    active: true,
    capabilities: [
      'workspace.unified',
      'device.modelCatalog',
      'device.cliActivity',
    ],
    providers: ['codex', 'codex2'] as CliProvider[],
    provider: 'codex' as CliProvider,
    authentication: null as RemoteCliAuthentication | null,
  })
  const calls: string[] = []
  const pending: {
    resolve: (value: unknown) => void
    reject: (cause: Error) => void
  }[] = []
  const running = ref<CliProvider[]>([])
  const scope = effectScope()
  const catalog = scope.run(() =>
    useCliCatalog({
      context: () => context,
      runningProviders: running,
      refreshAuthentication,
      request: (action) => {
        calls.push(action)

        return new Promise((resolve, reject) => {
          pending.push({ resolve, reject })
        })
      },
    }),
  )!

  return { context, calls, pending, running, scope, catalog }
}

const models = [
  {
    provider: 'codex2',
    authentication: 'authenticated',
    models: [
      {
        id: 'opus',
        name: 'Opus',
        efforts: ['high'],
        defaultEffort: 'high',
        isDefault: true,
      },
    ],
  },
]

test('任务结束后重新读取接入活动，迟到的轮询结果不能恢复运行标记', async () => {
  const f = fixture()

  try {
    f.running.value = ['codex', 'codex2']

    const poll = f.catalog.refreshActivity()
    const completion = f.catalog.refreshActivity(true)

    f.pending[1].resolve({ running: ['codex2'] })

    await completion

    assert.deepEqual(f.running.value, ['codex2'])

    f.pending[0].resolve({ running: ['codex', 'codex2'] })

    await poll

    assert.deepEqual(f.running.value, ['codex2'])
  } finally {
    f.scope.stop()
  }
})

test('目录中的 Codex 路由失败提示检查电脑端网络和代理', async () => {
  const f = fixture()

  try {
    const request = f.catalog.refreshModels()

    f.pending[0].resolve([
      {
        provider: 'codex',
        models: [],
        error: 'workspace routing discovery failed',
      },
      { provider: 'codex2', models: [], error: '配置无效，请检查模型提供商' },
    ])

    await request

    assert.match(f.catalog.error.value, new RegExp('请检查电脑端网络和代理'))

    assert.equal(f.catalog.models.value[0].error, f.catalog.error.value)

    assert.equal(f.catalog.models.value[1].error, '配置无效，请检查模型提供商')
  } finally {
    f.scope.stop()
  }
})

for (const source of ['activity', 'models'] as const) {
  test(`${source} 登录摘要不能单独覆盖当前账号，复核后菜单与工作区保持一致`, async () => {
    let checks = 0
    const f = fixture(async () => {
      checks++

      assert.equal(f.catalog.authentication.value.codex, 'authenticated')

      f.context.authentication = { state: 'required' }
    })

    try {
      f.context.authentication = { state: 'authenticated' }
      const request =
        source === 'activity'
          ? f.catalog.refreshActivity()
          : f.catalog.refreshModels()

      f.pending[0].resolve(
        source === 'activity'
          ? { authentication: { codex: 'required', codex2: 'required' } }
          : [
              { provider: 'codex', authentication: 'required', models: [] },
              { provider: 'codex2', authentication: 'required', models: [] },
            ],
      )

      await request

      assert.equal(checks, 1)

      assert.equal(f.context.provider, 'codex')

      assert.equal(f.context.authentication.state, 'required')

      assert.equal(f.catalog.authentication.value.codex, 'required')

      assert.equal(f.catalog.authentication.value.codex2, 'required')
    } finally {
      f.scope.stop()
    }
  })

  test(`${source} 迟到的未登录摘要不能覆盖刚完成的登录，也不会触发重复复核`, async () => {
    let checks = 0
    const f = fixture(async () => {
      checks++
    })

    try {
      f.context.authentication = { state: 'required' }
      const request =
        source === 'activity'
          ? f.catalog.refreshActivity()
          : f.catalog.refreshModels()

      f.context.authentication = { state: 'authenticated' }

      f.pending[0].resolve(
        source === 'activity'
          ? { authentication: { codex: 'required' } }
          : [{ provider: 'codex', authentication: 'required', models: [] }],
      )

      await request

      assert.equal(checks, 0)

      assert.equal(f.catalog.authentication.value.codex, 'authenticated')

      assert.ok(
        f.catalog.models.value.every(
          (entry) => entry.authentication === 'authenticated',
        ),
      )
    } finally {
      f.scope.stop()
    }
  })
}

test('退出更新使旧活动和模型查询失效，菜单同步支持退出的接入并保持未登录状态', async () => {
  const f = fixture()

  try {
    const activity = f.catalog.refreshActivity()
    const catalog = f.catalog.refreshModels()

    f.catalog.updateAuthentication('codex2', { state: 'required' })

    f.pending[0].resolve({
      running: [],
      authentication: { codex2: 'authenticated' },
      logoutProviders: ['codex2'],
    })

    f.pending[1].resolve(models)

    await Promise.all([activity, catalog])

    assert.equal(f.catalog.authentication.value.codex2, 'required')

    assert.deepEqual(f.catalog.models.value, [])

    const fresh = f.catalog.refreshActivity()

    f.pending[2].resolve({
      running: [],
      authentication: { codex2: 'required' },
      logoutProviders: ['codex2', 'bad-provider'],
    })

    await fresh

    assert.deepEqual(f.catalog.logoutProviders.value, ['codex2'])

    assert.equal(f.catalog.authentication.value.codex2, 'required')

    f.catalog.reset()

    assert.deepEqual(f.catalog.logoutProviders.value, [])
  } finally {
    f.scope.stop()
  }
})

test('模型目录失效后重新查询，旧响应不能提前结束新查询的加载状态', async () => {
  const f = fixture()

  try {
    const previous = f.catalog.refreshModels()

    f.catalog.invalidate()
    const current = f.catalog.refreshModels()

    f.pending[0].resolve(models)

    await previous

    assert.equal(f.catalog.loading.value, true)

    assert.equal(f.catalog.models.value.length, 0)

    f.pending[1].resolve(models)

    await current

    assert.equal(f.catalog.loading.value, false)

    assert.equal(f.catalog.models.value[0].models[0].id, 'opus')
  } finally {
    f.scope.stop()
  }
})

test('目录模块按能力查询并合并重复请求，失败保留最近数据，重置使旧响应失效', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const f = fixture()

  try {
    f.context.capabilities = []

    await f.catalog.refreshModels()

    assert.deepEqual(f.calls, [])

    f.context.capabilities = ['workspace.unified', 'device.modelCatalog']
    const first = f.catalog.refreshModels()

    assert.equal(f.catalog.loading.value, true)

    await f.catalog.refreshModels()

    assert.deepEqual(f.calls, ['device.modelCatalog'])

    f.pending[0].resolve(models)

    await first

    assert.equal(f.catalog.loading.value, false)

    assert.equal(f.catalog.models.value[0].models[0].id, 'opus')

    assert.equal(f.catalog.authentication.value.codex2, 'authenticated')

    context.mock.timers.setTime(130000)
    const failed = f.catalog.refreshModels()

    assert.equal(f.catalog.loading.value, true)

    f.pending[1].reject(new Error('目录不可用'))

    await failed

    assert.equal(f.catalog.loading.value, false)

    assert.equal(f.catalog.error.value, '目录不可用')

    assert.equal(f.catalog.models.value[0].models[0].id, 'opus')

    context.mock.timers.setTime(135000)
    const stale = f.catalog.refreshModels()

    f.catalog.invalidate()

    assert.equal(f.catalog.loading.value, false)
    const current = f.catalog.refreshModels()

    assert.equal(f.catalog.loading.value, true)

    f.pending[3].resolve([])

    await current

    f.pending[2].resolve(models)

    await stale

    assert.equal(f.catalog.models.value.length, 0)

    assert.equal(f.catalog.error.value, '')
  } finally {
    f.scope.stop()
  }
})

test('反复打开模型弹窗和接入菜单不会高频查询，失败冷却且连接变化立即失效', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const f = fixture()

  try {
    const first = f.catalog.refreshModels()

    f.pending[0].resolve(models)

    await first

    for (let index = 0; index < 100; index++) {
      await f.catalog.refreshModels()
    }

    assert.equal(f.calls.length, 1)

    context.mock.timers.setTime(130000)
    const failed = f.catalog.refreshModels()

    f.pending[1].reject(new Error('服务不可用'))

    await failed

    for (let index = 0; index < 100; index++) {
      await f.catalog.refreshModels()
    }

    assert.equal(f.calls.length, 2)

    const activity = f.catalog.refreshActivity()

    f.pending[2].resolve({
      running: [],
      authentication: { codex2: 'authenticated' },
    })

    await activity

    for (let index = 0; index < 100; index++) {
      await f.catalog.refreshActivity()
    }

    assert.equal(f.calls.length, 3)

    const previousModels = f.catalog.models.value
    const previousAuthentication = f.catalog.authentication.value

    context.mock.timers.setTime(135000)
    const nextActivity = f.catalog.refreshActivity()

    f.pending[3].resolve({
      running: [],
      authentication: { codex2: 'authenticated' },
    })

    await nextActivity

    assert.equal(f.calls.length, 4)

    assert.equal(f.catalog.models.value, previousModels)

    assert.equal(f.catalog.authentication.value, previousAuthentication)

    f.catalog.invalidate()
    const fresh = f.catalog.refreshModels()

    f.pending[4].resolve([])

    await fresh

    assert.equal(f.calls.length, 5)
  } finally {
    f.scope.stop()
  }
})

test('部分接入模型查询失败只冷却五秒，当前接入错误可见且恢复后清除', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const f = fixture()

  try {
    const first = f.catalog.refreshModels()

    f.pending[0].resolve([
      ...models,
      {
        provider: 'codex',
        authentication: 'authenticated',
        models: [],
        error: '模型暂不可用',
      },
    ])

    await first

    assert.equal(f.catalog.error.value, '模型暂不可用')

    context.mock.timers.setTime(104999)

    await f.catalog.refreshModels()

    assert.equal(f.calls.length, 1)

    context.mock.timers.setTime(105000)
    const retry = f.catalog.refreshModels()

    assert.equal(f.calls.length, 2)

    f.pending[1].resolve(models)

    await retry

    assert.equal(f.catalog.error.value, '')
  } finally {
    f.scope.stop()
  }
})

test('登录状态发生实际变化时立即使目录缓存失效，新账号不等待三十秒', async () => {
  const f = fixture()

  try {
    f.context.provider = 'codex2'

    f.context.authentication = { state: 'required' }
    const first = f.catalog.refreshModels()

    f.pending[0].resolve([
      { provider: 'codex2', authentication: 'required', models: [] },
    ])

    await first

    f.context.authentication = { state: 'authenticated' }
    const loggedIn = f.catalog.refreshModels()

    assert.equal(f.calls.length, 2)

    f.pending[1].resolve(models)

    await loggedIn

    assert.equal(f.catalog.models.value[0].models[0].id, 'opus')

    f.context.authentication = { state: 'required' }

    assert.equal(f.catalog.models.value.length, 0)
  } finally {
    f.scope.stop()
  }
})

test('活动查询仅在前台运行，过滤非法状态，新登录自动读取目录，当前账号状态同步', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const f = fixture()

  try {
    f.context.authentication = { state: 'required' }

    await nextTick()

    assert.equal(f.catalog.authentication.value.codex, 'required')

    f.context.active = false

    await f.catalog.refreshActivity()

    assert.equal(f.calls.length, 0)

    f.context.active = true
    const activity = f.catalog.refreshActivity()

    await f.catalog.refreshActivity()

    assert.equal(f.calls.length, 1)

    f.pending[0].resolve({
      running: ['codex2', 'invalid', 'codex2'],
      authentication: {
        codex2: 'authenticated',
        codex: 'invalid',
        invalid: 'required',
      },
    })

    await activity

    assert.deepEqual(f.running.value, ['codex2'])

    assert.deepEqual(f.catalog.authentication.value, {
      codex: 'required',
      codex2: 'authenticated',
    })

    assert.deepEqual(f.calls, ['device.cliActivity', 'device.modelCatalog'])

    f.pending[1].resolve(models)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(f.catalog.models.value.length, 1)

    context.mock.timers.setTime(105000)
    const failed = f.catalog.refreshActivity()

    f.pending[2].reject(new Error('状态不可用'))

    await failed

    assert.deepEqual(f.running.value, ['codex2'])
  } finally {
    f.scope.stop()
  }
})

test('断线及卸载后的目录和活动结果不会回填到新连接或已释放的模块', async () => {
  const f = fixture()

  try {
    const oldActivity = f.catalog.refreshActivity()

    f.context.revision++
    const newActivity = f.catalog.refreshActivity()

    f.pending[1].resolve({ running: ['codex'] })

    await newActivity

    f.pending[0].resolve({ running: ['codex2'] })

    await oldActivity

    assert.deepEqual(f.running.value, ['codex'])

    const pending = f.catalog.refreshModels()

    f.scope.stop()

    f.pending[2].resolve(models)

    await pending

    assert.equal(f.catalog.models.value.length, 0)

    await f.catalog.refreshModels()

    assert.equal(f.calls.length, 3)
  } finally {
    f.scope.stop()
  }
})
