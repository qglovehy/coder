import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, h, nextTick, ref } from 'vue'
import { cliAuthorizationUrl } from '@coder/protocol/cliAuthentication'
import { useCliAuthentication } from '../src/composables/useCliAuthentication'
import type { RemoteCliAuthentication } from '../src/types/protocol'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

const authorization: RemoteCliAuthentication = {
  state: 'pending',
  authorizationUrl: 'https://auth.x.ai/device?user_code=TEST-1234',
  userCode: 'TEST-1234',
  pollIntervalMs: 3000,
}

for (const provider of ['codex', 'codex2', 'codex3'] as const) {
  for (const loginTarget of ['browser', 'computer'] as const) {
    test(provider + ' 登录失败保留 ' + loginTarget + ' 授权入口', async () => {
      const scope = effectScope()
      const message = 'device code request failed with status 403 Forbidden'
      const auth = scope.run(() =>
        useCliAuthentication({
          context: () => provider,
          provider: () => provider,
          supported: () => true,
          active: () => false,
          authenticated: () => {},
          request: async (action) => {
            if (action === 'auth.login') {
              throw new Error(message)
            }

            return { state: 'required', loginTarget }
          },
        }),
      )!
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/chat/CliLoginPanel.vue',
          import.meta.url,
        ),
        {
          '@/services/transport': { transport: { request: async () => ({}) } },
          '@/components/AppIcon.vue': { render: () => null },
          '@/services/resourceLinks': { openWebBrowser: () => {} },
        },
        {},
        'h5',
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            provider,
            state: auth.state.value,
            connected: true,
            busy: auth.busy.value,
          }),
      })
      let mounted = false

      try {
        await auth.refresh()

        await auth.login()

        assert.equal(auth.state.value?.state, 'unavailable')

        assert.equal(auth.state.value?.message, message)

        assert.equal(auth.state.value?.loginTarget, loginTarget)

        assert.equal(auth.state.value?.authorizationUrl, undefined)

        assert.equal(auth.state.value?.userCode, undefined)

        app.mount(root)

        mounted = true

        const label = loginTarget === 'browser' ? '开始登录' : '在电脑登录'

        assert.ok(
          find(
            root,
            (entry) => entry.type === 'button' && entry.text.trim() === label,
          ),
        )

        auth.reset()

        assert.equal(auth.state.value, null)
      } finally {
        if (mounted) {
          app.unmount()
        }

        scope.stop()
      }
    })
  }
}

for (const provider of ['codex', 'codex2', 'codex3'] as const) {
  test(
    provider + ' 服务器授权链接在用户浏览器使用，设备码和回填码分别校验',
    async () => {
      const scope = effectScope()
      const authorizationUrl =
        'https://auth.openai.com/oauth/authorize?state=test'
      const state: RemoteCliAuthentication = {
        state: 'pending',
        loginTarget: 'browser',
        authorizationUrl,
      }
      const auth = scope.run(() =>
        useCliAuthentication({
          context: () => provider,
          provider: () => provider,
          supported: () => true,
          active: () => false,
          authenticated: () => {},
          request: async () => ({ ...state }),
        }),
      )!

      try {
        await auth.login()

        assert.equal(auth.state.value?.state, 'pending')

        assert.equal(auth.state.value?.authorizationUrl, authorizationUrl)

        assert.equal(auth.state.value?.userCode, undefined)

        assert.equal(
          auth.state.value?.authorizationCodeRequired,
          state.authorizationCodeRequired,
        )
      } finally {
        scope.stop()
      }
    },
  )
}

for (const platform of ['h5', 'app'] as const) {
  test(
    platform + ' Linux Codex 普通授权在当前浏览器打开且不显示设备码输入',
    async () => {
      const opened: string[] = []
      const authorizationUrl =
        'https://auth.openai.com/oauth/authorize?state=fixture'
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/chat/CliLoginPanel.vue',
          import.meta.url,
        ),
        {
          '@/services/transport': { transport: { request: async () => ({}) } },
          '@/components/AppIcon.vue': { render: () => null },
          '@/services/resourceLinks': {
            openWebBrowser: (url: string) => opened.push(url),
          },
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            provider: 'codex',
            connected: true,
            busy: false,
            state: {
              state: 'pending',
              loginTarget: 'browser',
              authorizationUrl,
            },
          }),
      })

      app.mount(root)

      try {
        const open = find(
          root,
          (entry) =>
            entry.type === 'button' && entry.text.trim() === '前往登录',
        )!

        ;(open.props.onClick as () => void)()

        assert.deepEqual(opened, [authorizationUrl])

        assert.equal(
          find(root, (entry) => entry.props['aria-label'] === '复制授权码'),
          undefined,
        )

        assert.equal(
          find(root, (entry) => entry.type === 'input'),
          undefined,
        )
      } finally {
        app.unmount()
      }
    },
  )
}

for (const provider of ['codex', 'codex2', 'codex3'] as const) {
  for (const platform of ['h5', 'app'] as const) {
    test(
      provider + ' ' + platform + ' 免 SSH 登录回填完整回调地址且提交后清空',
      async () => {
        const calls: unknown[] = []
        const opened: string[] = []
        let refreshed = 0
        const authorizationUrl =
          'https://auth.openai.com/oauth/authorize?state=fixture'
        const callbackUrl =
          'http://127.0.0.1:1455/auth/callback?code=fixture-private&state=fixture'
        const component = compileComponent(
          new URL(
            '../src/pages/workspace/components/chat/CliLoginPanel.vue',
            import.meta.url,
          ),
          {
            '@/services/transport': {
              transport: {
                request: async (action: string, payload: unknown) => {
                  calls.push({ action, payload })

                  return { state: 'pending' }
                },
              },
            },
            '@/components/AppIcon.vue': { render: () => null },
            '@/services/resourceLinks': {
              openWebBrowser: (url: string) => opened.push(url),
            },
          },
          {},
          platform,
        )
        const root = node('root')
        const app = renderer().createApp({
          render: () =>
            h(component, {
              provider,
              connected: true,
              busy: false,
              state: {
                state: 'pending',
                loginTarget: 'browser',
                authorizationUrl,
                authorizationCallbackRequired: true,
              },
              onRefresh: () => refreshed++,
            }),
        })

        app.mount(root)

        try {
          const open = find(
            root,
            (entry) =>
              entry.type === 'button' && entry.text.trim() === '前往登录',
          )!

          ;(open.props.onClick as () => void)()

          assert.deepEqual(opened, [authorizationUrl])
          const input = find(
            root,
            (entry) =>
              entry.type === 'input' &&
              entry.props['aria-label'] === '登录回调地址',
          )!

          assert.equal(
            platform === 'h5'
              ? input.props.type
              : Boolean(input.props.password),
            platform === 'h5' ? 'text' : false,
          )

          ;(input.props.onInput as (event: unknown) => void)({
            detail: { value: callbackUrl },
          })

          await nextTick()
          const submit = find(
            root,
            (entry) =>
              entry.type === 'button' && entry.text.trim() === '完成登录',
          )!

          await (submit.props.onClick as () => Promise<void>)()

          await nextTick()

          assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
            { action: 'auth.configure', payload: { callbackUrl } },
          ])

          assert.equal(input.props.value, '')

          assert.equal(refreshed, 1)

          await (submit.props.onClick as () => Promise<void>)()

          assert.equal(calls.length, 1)
        } finally {
          app.unmount()
        }
      },
    )
  }
}

test('授权地址仅接受对应 CLI 的官方 HTTPS 域名', () => {
  assert.equal(
    cliAuthorizationUrl('grok', authorization.authorizationUrl),
    authorization.authorizationUrl,
  )

  assert.equal(
    cliAuthorizationUrl('codex', 'https://auth.openai.com/codex/device'),
    'https://auth.openai.com/codex/device',
  )

  for (const url of [
    'javascript:alert(1)',
    'http://auth.x.ai/device',
    'https://auth.x.ai.attacker.invalid/',
    'https://user@auth.x.ai/',
    'https://127.0.0.1/login',
    'https://auth.openai.com/device',
  ]) {
    assert.throws(
      () => cliAuthorizationUrl('grok', url),
      new RegExp('无效授权地址'),
    )
  }
})

for (const provider of ['grok', 'codex', 'codex2', 'codex3'] as const) {
  test(
    provider + ' 用户点击才发起登录，轮询成功后恢复工作区且结束轮询',
    async (context) => {
      context.mock.timers.enable({ apis: ['setTimeout'] })
      const scope = effectScope()
      const calls: string[] = []
      let approved = false
      let restored = 0
      const auth = scope.run(() =>
        useCliAuthentication({
          context: () => 'pc#' + provider,
          provider: () => provider,
          supported: () => true,
          active: () => true,
          authenticated: () => {
            restored++
          },
          request: async (action) => {
            calls.push(action)

            return approved
              ? { state: 'authenticated' }
              : action === 'auth.login' || calls.includes('auth.login')
                ? provider !== 'grok'
                  ? {
                      state: 'pending',
                      loginTarget: 'computer',
                      pollIntervalMs: 3000,
                    }
                  : { ...authorization }
                : { state: 'required' }
          },
        }),
      )!

      try {
        await auth.refresh()

        assert.equal(auth.visible.value, true)

        assert.deepEqual(calls, ['auth.status'])

        await auth.login()

        assert.equal(auth.state.value?.state, 'pending')

        assert.equal(
          auth.state.value?.userCode,
          provider === 'grok' ? 'TEST-1234' : undefined,
        )

        approved = true

        context.mock.timers.tick(3000)

        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.equal(auth.visible.value, false)

        assert.equal(restored, 1)

        context.mock.timers.tick(30000)

        assert.deepEqual(calls, ['auth.status', 'auth.login', 'auth.status'])
      } finally {
        scope.stop()
      }
    },
  )
}

test('切换电脑或 CLI 后旧授权响应不覆盖新状态，查询错误可重新检查恢复', async () => {
  const scope = effectScope()
  const current = ref('old#grok')
  let finish!: (value: RemoteCliAuthentication) => void
  let fail = false
  const auth = scope.run(() =>
    useCliAuthentication({
      context: () => current.value,
      provider: () => 'grok',
      supported: () => true,
      active: () => true,
      authenticated: () => {},
      request: async () => {
        if (current.value.startsWith('old')) {
          return new Promise((resolve) => {
            finish = resolve
          })
        }

        if (fail) {
          throw new Error('连接已断开')
        }

        return { state: 'required' }
      },
    }),
  )!

  try {
    const old = auth.refresh()

    auth.reset()

    current.value = 'new#grok'

    await auth.refresh()

    finish({ ...authorization })

    await old

    assert.deepEqual(auth.state.value, { state: 'required' })

    fail = true

    await auth.refresh()

    assert.equal(auth.state.value?.state, 'unavailable')

    assert.equal(auth.state.value?.message, '连接已断开')

    fail = false

    await auth.refresh()

    assert.equal(auth.state.value?.state, 'required')
  } finally {
    scope.stop()
  }
})

for (const returnedFailure of [false, true]) {
  test(`Codex 首次路由发现超时后自动恢复工作区（${returnedFailure ? '状态响应' : '请求异常'}）`, async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout'] })
    const scope = effectScope()
    let calls = 0
    let restored = 0
    const auth = scope.run(() =>
      useCliAuthentication({
        context: () => 'pc#codex',
        provider: () => 'codex',
        supported: () => true,
        active: () => true,
        authenticated: () => restored++,
        request: async (action) => {
          assert.equal(action, 'auth.status')

          calls++

          if (calls === 1) {
            const message = 'workspace routing discovery timed out'

            if (returnedFailure) {
              return { state: 'unavailable', message }
            }

            throw new Error(message)
          }

          return { state: 'authenticated' }
        },
      }),
    )!

    try {
      await auth.refresh()

      assert.match(
        auth.state.value?.message || '',
        new RegExp('请检查电脑端网络和代理.*自动重试'),
      )

      assert.doesNotMatch(
        auth.state.value?.message || '',
        new RegExp('timed out'),
      )

      context.mock.timers.tick(3000)

      await new Promise<void>((resolve) => setImmediate(resolve))

      assert.equal(auth.visible.value, false)

      assert.equal(restored, 1)

      context.mock.timers.tick(30000)

      assert.equal(calls, 2)
    } finally {
      scope.stop()
    }
  })
}

test('Codex 持续路由超时最多重试三次，手动检查可恢复且不会自动登录', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const scope = effectScope()
  let calls = 0
  let ready = false
  const auth = scope.run(() =>
    useCliAuthentication({
      context: () => 'pc#codex',
      provider: () => 'codex',
      supported: () => true,
      active: () => true,
      authenticated: () => {},
      request: async (action) => {
        assert.equal(action, 'auth.status')

        calls++

        if (!ready) {
          throw new Error('workspace routing discovery timed out')
        }

        return { state: 'authenticated' }
      },
    }),
  )!

  try {
    await auth.refresh()

    for (let attempt = 0; attempt < 4; attempt++) {
      context.mock.timers.tick(3000)

      await new Promise<void>((resolve) => setImmediate(resolve))
    }

    assert.equal(calls, 4)

    assert.match(
      auth.state.value?.message || '',
      new RegExp('请检查电脑端网络和代理.*重新检查'),
    )

    assert.doesNotMatch(
      auth.state.value?.message || '',
      new RegExp('自动重试|timed out'),
    )

    await auth.refresh()

    context.mock.timers.tick(3000)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(calls, 6)

    ready = true

    await auth.refresh()

    assert.equal(auth.visible.value, false)

    context.mock.timers.tick(30000)

    assert.equal(calls, 7)
  } finally {
    scope.stop()
  }
})

for (const returnedFailure of [false, true]) {
  test(`Codex 路由失败提示检查电脑网络，恢复后才显示登录入口（${returnedFailure ? '状态响应' : '请求异常'}）`, async () => {
    const scope = effectScope()
    let ready = false
    const auth = scope.run(() =>
      useCliAuthentication({
        context: () => 'pc#codex',
        provider: () => 'codex',
        supported: () => true,
        active: () => true,
        authenticated: () => {},
        request: async (action) => {
          assert.equal(action, 'auth.status')

          if (ready) {
            return { state: 'required', loginTarget: 'computer' }
          }

          const message = 'workspace routing discovery failed'

          if (returnedFailure) {
            return { state: 'unavailable', message }
          }

          throw new Error(message)
        },
      }),
    )!

    try {
      await auth.refresh()

      assert.equal(auth.state.value?.state, 'unavailable')

      assert.equal(auth.state.value?.loginDisabled, true)

      assert.match(
        auth.state.value?.message || '',
        new RegExp('请检查电脑端网络和代理.*恢复后点「重新检查」'),
      )

      ready = true

      await auth.refresh()

      assert.deepEqual(auth.state.value, {
        state: 'required',
        loginTarget: 'computer',
      })
    } finally {
      scope.stop()
    }
  })
}

for (const interruptedBy of [
  'background',
  'context',
  'reset',
  'dispose',
] as const) {
  test(`Codex 超时重试在 ${interruptedBy} 后不再请求`, async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout'] })
    const scope = effectScope()
    let active = true
    let current = 'pc#codex'
    let calls = 0
    const auth = scope.run(() =>
      useCliAuthentication({
        context: () => current,
        provider: () => 'codex',
        supported: () => true,
        active: () => active,
        authenticated: () => {},
        request: async () => {
          calls++

          throw new Error('workspace routing discovery timed out')
        },
      }),
    )!

    try {
      await auth.refresh()

      assert.match(auth.state.value?.message || '', new RegExp('自动重试'))

      if (interruptedBy === 'background') {
        active = false
      } else if (interruptedBy === 'context') {
        current = 'other#codex'
      } else if (interruptedBy === 'reset') {
        auth.reset()
      } else {
        scope.stop()
      }

      context.mock.timers.tick(30000)

      await new Promise<void>((resolve) => setImmediate(resolve))

      assert.equal(calls, 1)
    } finally {
      scope.stop()
    }
  })
}

test('真实配置或授权错误不进入路由超时重试', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const scope = effectScope()
  let calls = 0
  const auth = scope.run(() =>
    useCliAuthentication({
      context: () => 'pc#codex',
      provider: () => 'codex',
      supported: () => true,
      active: () => true,
      authenticated: () => {},
      request: async () => {
        calls++

        throw new Error('配置无效，请检查模型提供商')
      },
    }),
  )!

  try {
    await auth.refresh()

    context.mock.timers.tick(30000)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(calls, 1)

    assert.equal(auth.state.value?.message, '配置无效，请检查模型提供商')
  } finally {
    scope.stop()
  }
})

test('Grok 授权后等待模型自动恢复，初始化暂时失败也继续重试，成功后停止查询', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const scope = effectScope()
  let calls = 0
  let restored = 0
  const auth = scope.run(() =>
    useCliAuthentication({
      context: () => 'pc#grok',
      provider: () => 'grok',
      supported: () => true,
      active: () => true,
      authenticated: () => restored++,
      request: async () => {
        calls++

        if (calls === 1) {
          return { ...authorization }
        }

        if (calls === 2) {
          return { state: 'preparing', pollIntervalMs: 1000 }
        }

        if (calls === 3) {
          throw new Error('尚未获取可用模型')
        }

        return { state: 'authenticated' }
      },
    }),
  )!

  try {
    await auth.login()

    context.mock.timers.tick(3000)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(auth.state.value?.state, 'preparing')

    context.mock.timers.tick(1000)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(auth.state.value?.state, 'unavailable')

    context.mock.timers.tick(3000)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(auth.visible.value, false)

    assert.equal(restored, 1)

    context.mock.timers.tick(30000)

    assert.equal(calls, 4)
  } finally {
    scope.stop()
  }
})

test('模型准备超过一分钟会明确报错并停止轮询，手动重新检查可恢复', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const scope = effectScope()
  let calls = 0
  let ready = false
  const auth = scope.run(() =>
    useCliAuthentication({
      context: () => 'pc#grok',
      provider: () => 'grok',
      supported: () => true,
      active: () => true,
      authenticated: () => {},
      request: async () => {
        calls++

        return ready ? { state: 'authenticated' } : { state: 'preparing' }
      },
    }),
  )!

  try {
    await auth.refresh()

    context.mock.timers.tick(60000)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(auth.state.value?.state, 'unavailable')

    assert.match(auth.state.value?.message || '', new RegExp('模型准备超时'))

    context.mock.timers.tick(60000)

    assert.equal(calls, 2)

    ready = true

    await auth.refresh()

    assert.equal(auth.visible.value, false)
  } finally {
    scope.stop()
  }
})

for (const provider of [
  'codex',
  'codex2',
  'codex3',
  'grok',
  'deepseek',
  'api-test',
] as const) {
  test(
    provider + ' 登录成功但没有模型时停止轮询，重新检查模型就绪后才进入工作区',
    async (context) => {
      context.mock.timers.enable({ apis: ['setTimeout'] })
      const scope = effectScope()
      let modelsReady = false
      let calls = 0
      let restored = 0
      const auth = scope.run(() =>
        useCliAuthentication({
          context: () => 'pc#' + provider,
          provider: () => provider,
          supported: () => true,
          active: () => true,
          authenticated: () => restored++,
          request: async (action) => {
            assert.equal(action, 'auth.status')

            calls++

            return { state: 'authenticated' }
          },
          models: async () =>
            modelsReady
              ? [
                  {
                    id: 'model',
                    name: '模型',
                    isDefault: true,
                    defaultEffort: '',
                    efforts: [],
                  },
                ]
              : [],
        }),
      )!

      try {
        await auth.refresh()

        assert.equal(auth.state.value?.state, 'unavailable')

        assert.match(
          auth.state.value?.message || '',
          new RegExp('已登录.*暂无可用模型'),
        )

        assert.equal(auth.busy.value, false)

        assert.equal(restored, 0)

        context.mock.timers.tick(120000)

        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.equal(calls, 1)

        modelsReady = true

        await auth.refresh()

        assert.equal(auth.visible.value, false)

        assert.equal(restored, 1)
      } finally {
        scope.stop()
      }
    },
  )
}

test('模型准备期间的间歇错误不重置等待期限，自动检查不反复切换按钮加载状态', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const scope = effectScope()
  let calls = 0
  let resolveRead!: (state: RemoteCliAuthentication) => void
  const auth = scope.run(() =>
    useCliAuthentication({
      context: () => 'pc#grok',
      provider: () => 'grok',
      supported: () => true,
      active: () => true,
      authenticated: () => {},
      request: async () => {
        calls++

        if (calls === 2) {
          throw new Error('暂时断线')
        }

        if (calls === 3) {
          return new Promise((resolve) => {
            resolveRead = resolve
          })
        }

        return { state: 'preparing' }
      },
    }),
  )!

  try {
    await auth.refresh()

    context.mock.timers.tick(30000)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(auth.state.value?.state, 'unavailable')

    context.mock.timers.tick(3000)

    assert.equal(auth.busy.value, false)

    resolveRead({ state: 'preparing' })

    await new Promise<void>((resolve) => setImmediate(resolve))

    context.mock.timers.tick(30000)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(auth.state.value?.state, 'unavailable')

    assert.match(auth.state.value?.message || '', new RegExp('模型准备超时'))

    context.mock.timers.tick(120000)

    assert.equal(calls, 4)
  } finally {
    scope.stop()
  }
})

test('核实可用模型期间切换上下文，迟到的空目录不覆盖新登录状态', async () => {
  const scope = effectScope()
  const current = ref('old')
  let resolveModels!: (models: []) => void
  const auth = scope.run(() =>
    useCliAuthentication({
      context: () => current.value,
      provider: () => 'codex',
      supported: () => true,
      active: () => true,
      authenticated: () => {},
      request: async () =>
        current.value === 'old'
          ? { state: 'authenticated' }
          : { state: 'required' },
      models: () =>
        new Promise((resolve) => {
          resolveModels = resolve
        }),
    }),
  )!

  try {
    const old = auth.refresh()

    await new Promise<void>((resolve) => setImmediate(resolve))

    auth.reset()

    current.value = 'new'

    await auth.refresh()

    resolveModels([])

    await old

    assert.equal(auth.state.value?.state, 'required')
  } finally {
    scope.stop()
  }
})

test('登录中断的请求最多自动重试三次，切换上下文后取消所有旧轮询', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const scope = effectScope()
  let calls = 0
  let failing = false
  const auth = scope.run(() =>
    useCliAuthentication({
      context: () => 'pc#grok',
      provider: () => 'grok',
      supported: () => true,
      active: () => true,
      authenticated: () => {},
      request: async () => {
        calls++

        if (failing) {
          throw new Error('连接中断')
        }

        return { ...authorization }
      },
    }),
  )!

  try {
    await auth.login()

    failing = true

    for (let attempt = 0; attempt < 4; attempt++) {
      context.mock.timers.tick(3000)

      await new Promise<void>((resolve) => setImmediate(resolve))
    }

    context.mock.timers.tick(30000)

    assert.equal(calls, 5)

    assert.equal(auth.state.value?.state, 'unavailable')

    failing = false

    await auth.refresh()

    auth.reset()

    context.mock.timers.tick(30000)

    assert.equal(calls, 6)

    assert.equal(auth.state.value, null)
  } finally {
    scope.stop()
  }
})

for (const platform of ['h5', 'app'] as const) {
  test(
    platform + ' 共用登录面板支持 Grok 设备码及 Codex 电脑浏览器登录',
    async () => {
      const state = ref<RemoteCliAuthentication>({ state: 'required' })
      const provider = ref<'grok' | 'codex'>('grok')
      const opened: string[] = []
      const copied: string[] = []
      let refreshed = 0
      let logins = 0
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/chat/CliLoginPanel.vue',
          import.meta.url,
        ),
        {
          '@/services/transport': { transport: { request: async () => ({}) } },
          '@/components/AppIcon.vue': { render: () => null },
          '@/services/resourceLinks': {
            openWebBrowser: (url: string) => opened.push(url),
          },
        },
        {
          uni: {
            setClipboardData: ({ data }: { data: string }) => copied.push(data),
          },
        },
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            provider: provider.value,
            state: state.value,
            busy: false,
            connected: true,
            onLogin: () => {
              logins++

              state.value =
                provider.value === 'codex'
                  ? { state: 'pending', loginTarget: 'computer' }
                  : { ...authorization }
            },
            onRefresh: () => {
              refreshed++
            },
          }),
      })

      app.mount(root)

      try {
        const start = find(
          root,
          (entry) =>
            entry.type === 'button' && entry.text.trim() === '开始登录',
        )!

        ;(start.props.onClick as () => void)()

        await nextTick()
        const open = find(
          root,
          (entry) =>
            entry.type === 'button' && entry.text.trim() === '前往登录',
        )!

        ;(open.props.onClick as () => void)()

        assert.deepEqual(opened, [authorization.authorizationUrl])
        const copy = find(
          root,
          (entry) =>
            entry.type === 'button' &&
            entry.props['aria-label'] === '复制授权码',
        )!

        ;(copy.props.onClick as () => void)()

        assert.deepEqual(copied, ['TEST-1234'])
        const refresh = find(
          root,
          (entry) =>
            entry.type === 'button' && entry.text.trim() === '重新检查',
        )!

        ;(refresh.props.onClick as () => void)()

        assert.equal(refreshed, 1)

        provider.value = 'codex'

        state.value = { state: 'required' }

        await nextTick()

        const computerLogin = find(
          root,
          (entry) =>
            entry.type === 'button' && entry.text.trim() === '在电脑登录',
        )!

        ;(computerLogin.props.onClick as () => void)()

        await nextTick()

        assert.equal(
          find(root, (entry) => entry.props['aria-label'] === '复制授权码'),
          undefined,
        )

        const reopen = find(
          root,
          (entry) =>
            entry.type === 'button' && entry.text.trim() === '重新打开登录',
        )!

        ;(reopen.props.onClick as () => void)()

        assert.equal(logins, 3)

        assert.deepEqual(opened, [authorization.authorizationUrl])

        provider.value = 'grok'

        state.value = { state: 'preparing' }

        await nextTick()

        assert.ok(find(root, (entry) => entry.text === '正在准备 Grok'))

        assert.equal(
          find(root, (entry) => entry.props['aria-label'] === '复制授权码'),
          undefined,
        )

        assert.equal(
          find(
            root,
            (entry) =>
              entry.type === 'button' && entry.text.trim() === '开始登录',
          ),
          undefined,
        )

        state.value = {
          state: 'unavailable',
          message: 'Grok 已登录，但暂无可用模型。请确认会员权益后重新检查。',
        }

        await nextTick()

        assert.ok(find(root, (entry) => entry.text === state.value.message))

        assert.equal(
          find(root, (entry) => entry.text === '请检查电脑端 CLI 后重新检查。'),
          undefined,
        )

        assert.ok(
          find(
            root,
            (entry) =>
              entry.type === 'button' && entry.text.trim() === '开始登录',
          ),
        )

        assert.ok(
          find(
            root,
            (entry) =>
              entry.type === 'button' && entry.text.trim() === '重新检查',
          ),
        )
      } finally {
        app.unmount()
      }
    },
  )
}
