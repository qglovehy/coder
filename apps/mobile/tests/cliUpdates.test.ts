import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'
import type { CliUpdateStatus } from '@coder/protocol/cliUpdates'
import type { BuiltinCliProvider } from '@coder/protocol/apiConnections'

test('Linux 设置显示实际 CLI 状态，保护当前 CLI，并可关闭其他 CLI', async () => {
  const available: BuiltinCliProvider[] = ['codex', 'codex2', 'codex3']
  let running: BuiltinCliProvider[] = ['codex']
  let failing = false
  let refreshCatalog: (() => void) | undefined
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/settings/CliUpdatesCard.vue',
      import.meta.url,
    ),
    {
      '@/components/AppIcon.vue': { render: () => null },
      '@/services/dialog': { showDialog: async () => ({ confirm: false }) },
      '@/services/transport': {
        transport: {
          subscribe: (handler: (event: { action: string }) => void) => {
            refreshCatalog = () => handler({ action: 'cli.catalogChanged' })

            return () => {
              refreshCatalog = undefined
            }
          },
          request: async (
            action: string,
            payload?: { provider: BuiltinCliProvider; enabled: boolean },
          ) => {
            if (action === 'device.setCliRunning') {
              if (failing) {
                throw new Error('保存失败')
              }

              const { provider, enabled } = payload!

              running = enabled
                ? [...running, provider]
                : running.filter((entry) => entry !== provider)
            }

            if (action === 'device.startupStatus') {
              return {
                supported: true,
                enabled: false,
                busy: false,
                mode: 'boot',
                message: '',
                error: '',
              }
            }

            return action === 'device.setCliRunning' ||
              action === 'device.cliStartupStatus'
              ? {
                  supported: true,
                  available,
                  providers: ['codex'],
                  running,
                  protected: ['codex'],
                  current: 'codex',
                }
              : []
          },
        },
      },
    },
    {},
    'h5',
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, { visible: true, connected: true, serverMode: true }),
  })

  /** 找到设置中指定账号的启停开关。
   * @param account 需要检查的开关对应的账号显示名。
   */
  function control(account: string) {
    return find(
      root,
      (element) => element.props['aria-label'] === '启停 ' + account,
    )!
  }

  app.mount(root)

  try {
    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(control('Codex 1').props['aria-checked'], true)

    assert.equal(control('Codex 1').props.disabled, true)

    assert.equal(control('Codex2').props['aria-checked'], false)

    running = [...running, 'codex3']

    refreshCatalog?.()

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(control('Codex3').props['aria-checked'], true)

    ;(control('Codex2').props.onClick as () => void)()

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.deepEqual(running, ['codex', 'codex3', 'codex2'])

    assert.equal(control('Codex2').props['aria-checked'], true)

    failing = true

    ;(control('Codex2').props.onClick as () => void)()

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(control('Codex2').props['aria-checked'], true)

    assert.ok(
      find(
        root,
        (element) =>
          element.props.role === 'alert' && element.text === '保存失败',
      ),
    )

    failing = false

    ;(control('Codex2').props.onClick as () => void)()

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(control('Codex2').props['aria-checked'], false)
  } finally {
    app.unmount()
  }
})

for (const platform of ['h5', 'app'] as const) {
  for (const serverMode of [false, true]) {
    test(
      platform +
        (serverMode ? ' Linux' : ' 桌面') +
        ' 设置支持确认重启、自动重连和失败反馈',
      async () => {
        const connected = ref(true)
        let confirmed = false
        let failing = false
        let restarts = 0
        const component = compileComponent(
          new URL(
            '../src/pages/workspace/components/settings/CliUpdatesCard.vue',
            import.meta.url,
          ),
          {
            '@/components/AppIcon.vue': { render: () => null },
            '@/services/dialog': {
              showDialog: async (options: { title: string }) => {
                assert.equal(
                  options.title,
                  serverMode ? '重启服务器代理' : '重启电脑代理',
                )

                return { confirm: confirmed }
              },
            },
            '@/services/transport': {
              transport: {
                request: async (action: string) => {
                  if (action === 'device.startupStatus') {
                    return {
                      supported: !serverMode,
                      enabled: false,
                      busy: false,
                      mode: 'boot',
                      message: serverMode
                        ? 'Linux 服务器自启动由 systemd 管理'
                        : '',
                      error: '',
                    }
                  }

                  if (action === 'device.restart') {
                    restarts++

                    if (failing) {
                      throw new Error('systemd 用户服务不可用')
                    }

                    return { restarting: true }
                  }

                  return []
                },
              },
            },
          },
          {},
          platform,
        )
        const root = node('root')
        const app = renderer().createApp({
          render: () =>
            h(component, {
              visible: true,
              connected: connected.value,
              serverMode,
            }),
        })

        app.mount(root)

        try {
          await new Promise<void>((resolve) => setImmediate(resolve))
          const row = find(
            root,
            (element) => element.props.class === 'agent-restart-row',
          )!

          assert.ok(row)

          assert.ok(
            find(
              row,
              (element) =>
                element.text === (serverMode ? '服务器代理' : '电脑代理'),
            ),
          )
          const button = find(row, (element) => element.type === 'button')!

          assert.equal(button.props.disabled, false)

          await (button.props.onClick as () => Promise<void>)()

          assert.equal(restarts, 0)

          confirmed = true

          await Promise.all([
            (button.props.onClick as () => Promise<void>)(),
            (button.props.onClick as () => Promise<void>)(),
          ])

          await nextTick()

          assert.equal(restarts, 1)

          assert.equal(button.props.disabled, true)

          assert.ok(
            find(root, (element) => element.text.includes('等待自动重连')),
          )

          connected.value = false

          await nextTick()

          connected.value = true

          await new Promise<void>((resolve) => setImmediate(resolve))

          assert.equal(button.props.disabled, false)

          assert.ok(
            find(root, (element) => element.text.includes('已重新连接')),
          )

          failing = true

          await (button.props.onClick as () => Promise<void>)()

          await nextTick()

          assert.equal(restarts, 2)

          assert.equal(button.props.disabled, false)

          assert.ok(
            find(
              root,
              (element) =>
                element.props.role === 'alert' &&
                element.text === 'systemd 用户服务不可用',
            ),
          )

          connected.value = false

          await nextTick()

          assert.equal(button.props.disabled, true)
        } finally {
          app.unmount()
        }
      },
    )
  }
}

for (const provider of ['codex', 'deepseek', 'grok', 'claude'] as const) {
  test(
    provider +
      ' 打开设置检查更新，有更新显示圆点并发送指定 CLI，关闭后忽略迟到结果',
    async () => {
      const visible = ref(true)
      const calls: string[] = []
      const state: CliUpdateStatus = {
        provider,
        installed: true,
        current: '1.9.0',
        latest: '1.10.0',
        available: true,
        updating: false,
        restartRequired: false,
        error: '',
      }
      let finish: ((value: CliUpdateStatus[]) => void) | undefined
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/settings/CliUpdatesCard.vue',
          import.meta.url,
        ),
        {
          '@/components/AppIcon.vue': { render: () => null },
          '@/services/transport': {
            transport: {
              request: async (
                action: string,
                payload?: { provider: string },
              ) => {
                if (action === 'device.startupStatus') {
                  return {
                    supported: true,
                    enabled: false,
                    busy: false,
                    mode: 'login',
                    message: '',
                    error: '',
                  }
                }

                calls.push(action)

                if (action === 'cli.update') {
                  assert.equal(payload?.provider, provider)

                  return [{ ...state, updating: true }]
                }

                if (calls.length > 2) {
                  return new Promise<CliUpdateStatus[]>((resolve) => {
                    finish = resolve
                  })
                }

                return [{ ...state }]
              },
            },
          },
        },
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () => h(component, { visible: visible.value, connected: true }),
      })

      app.mount(root)

      try {
        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.deepEqual(calls, ['cli.checkUpdates'])

        if (provider === 'grok') {
          assert.ok(find(root, (element) => element.text === 'Grok'))

          assert.equal(
            find(root, (element) => element.text === 'Grok CLI'),
            undefined,
          )
        }

        assert.ok(
          find(root, (element) => element.props.class === 'updates-dot'),
        )
        const row = find(
          root,
          (element) => element.props.class === 'updates-row',
        )!
        const update = find(row, 'button')!

        ;(update.props.onClick as () => void)()

        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.deepEqual(calls, ['cli.checkUpdates', 'cli.update'])

        assert.equal(update.props.disabled, true)

        visible.value = false

        await nextTick()

        visible.value = true

        await nextTick()

        visible.value = false

        await nextTick()

        finish?.([{ ...state }])

        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.equal(
          find(root, (element) => element.props.class === 'updates-dot'),
          undefined,
        )
      } finally {
        app.unmount()
      }
    },
  )
}

for (const provider of ['grok', 'claude', 'gemini'] as const) {
  test(
    provider + ' 未安装时提供下载入口，发送对应 CLI，不误报已是最新',
    async () => {
      const requests: string[] = []
      const state: CliUpdateStatus = {
        provider,
        installed: false,
        installable: true,
        current: '',
        latest: '1.0.0',
        available: false,
        updating: false,
        restartRequired: false,
        error: '',
      }
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/settings/CliUpdatesCard.vue',
          import.meta.url,
        ),
        {
          '@/components/AppIcon.vue': { render: () => null },
          '@/services/transport': {
            transport: {
              request: async (
                action: string,
                payload?: { provider: string },
              ) => {
                if (action === 'device.startupStatus') {
                  return {
                    supported: false,
                    enabled: false,
                    busy: false,
                    mode: 'login',
                    message: '',
                    error: '',
                  }
                }

                requests.push(action)

                if (action === 'cli.update') {
                  assert.equal(payload?.provider, provider)

                  return [{ ...state, updating: true }]
                }

                return [state]
              },
            },
          },
        },
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () => h(component, { visible: true, connected: true }),
      })

      app.mount(root)

      try {
        await new Promise<void>((resolve) => setImmediate(resolve))
        const row = find(
          root,
          (element) => element.props.class === 'updates-row',
        )!
        const button = find(row, 'button')!

        assert.equal(button.props.disabled, false)

        assert.ok(find(button, (element) => element.text.trim() === '下载'))

        ;(button.props.onClick as () => void)()

        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.deepEqual(requests, ['cli.checkUpdates', 'cli.update'])
      } finally {
        app.unmount()
      }
    },
  )
}
