import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { effectScope, h, nextTick, ref } from 'vue'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import ts from 'typescript'
import {
  beginActivityContext,
  flushActivity,
  installActivitySink,
  recordActivity,
  activityLogError,
  protectActivitySecrets,
} from '../src/services/activityLog'
import { useActivityLogs } from '../src/composables/useActivityLogs'
import { projectListIdentity } from '../src/services/projectListCache'
import { transport } from '../src/services/transport'
import type {
  ActivityLogList,
  ActivityLogPage,
  ClientActivity,
} from '@coder/protocol/activityLogs'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

/** 隔离持久化和计时器，验证日志不会逐次同步写入本机存储。
 * @param context 当前测试。
 */
function environment(context: TestContext) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'uni')
  const stored = new Map<string, unknown>()
  const writes: string[] = []

  Object.defineProperty(globalThis, 'uni', {
    configurable: true,
    value: {
      getStorageSync: (key: string) => stored.get(key),
      setStorageSync: (key: string, value: unknown) => {
        stored.set(key, structuredClone(value))

        writes.push(key)
      },
      removeStorageSync: (key: string) => {
        stored.delete(key)

        writes.push(key)
      },
      getSystemInfoSync: () => ({ uniPlatform: 'app' }),
      setClipboardData: ({ success }: { success: () => void }) => success(),
    },
  })

  context.mock.timers.enable({ apis: ['setTimeout'] })

  beginActivityContext('ws://test-' + Math.random(), 'connection-secret')

  context.after(async () => {
    installActivitySink({ ready: () => false, send: async () => undefined })

    await flushActivity()

    if (previous) {
      Object.defineProperty(globalThis, 'uni', previous)
    } else {
      Reflect.deleteProperty(globalThis, 'uni')
    }
  })

  return { stored, writes }
}

/** 等待日志批次的 Promise 和 Vue 监听完成。 */
async function settle() {
  await new Promise<void>((resolve) => setImmediate(resolve))

  await nextTick()
}

test('客户端事件批量同步，脱敏且不存会话正文；持久化不在点击调用栈执行', async (context) => {
  const { writes } = environment(context)
  const batches: ClientActivity[][] = []

  installActivitySink({
    ready: () => true,
    send: async (batch) => {
      batches.push(batch)
    },
  })

  protectActivitySecrets({ apiKey: 'api-secret-value' })
  const before = writes.length

  for (let index = 0; index < 20; index++) {
    recordActivity(
      'client.failure',
      {
        index,
        error: new Error('连接错误 connection-secret api-secret-value'),
        text: 'USER_PRIVATE_MESSAGE',
        apiKey: 'another-private-key',
      },
      'error',
    )
  }

  assert.equal(writes.length, before)

  assert.equal(batches.length, 0)

  context.mock.timers.tick(150)

  await settle()

  assert.ok(batches.length <= 2)

  assert.equal(batches.flat().length, 20)
  const serialized = JSON.stringify(batches)

  for (const value of [
    'connection-secret',
    'api-secret-value',
    'another-private-key',
    'USER_PRIVATE_MESSAGE',
  ]) {
    assert.equal(serialized.includes(value), false, value)
  }

  assert.ok(serialized.includes('连接错误'))

  assert.equal(activityLogError.value, '')
})

test('离线缓冲恢复后补传，失败不丢记录，切换电脑不会把旧日志传给新电脑', async (context) => {
  environment(context)
  const batches: ClientActivity[][] = []
  let ready = false
  let failed = true

  installActivitySink({
    ready: () => ready,
    send: async (batch) => {
      if (failed) {
        throw new Error('写盘失败')
      }

      batches.push(batch)
    },
  })

  beginActivityContext('ws://computer-a', 'token-a')

  recordActivity('app.background', { owner: 'A' })

  await flushActivity()

  assert.equal(batches.length, 0)

  beginActivityContext('ws://computer-b', 'token-b')

  recordActivity('app.foreground', { owner: 'B' })

  ready = true

  await flushActivity()

  assert.match(activityLogError.value, new RegExp('写盘失败'))

  failed = false

  await flushActivity()

  assert.equal(batches.flat().length, 1)

  assert.equal(JSON.stringify(batches).includes('"owner":"A"'), false)

  beginActivityContext('ws://computer-a', 'token-a')

  await flushActivity()

  assert.equal(batches.flat().length, 2)

  assert.ok(JSON.stringify(batches.at(-1)).includes('"owner":"A"'))
})

test('旧版网页更新事件恢复后能与其他客户端日志一起补传', async (context) => {
  const { stored } = environment(context)
  const url = 'ws://updated-computer'
  const token = 'update-token'
  const key = 'coder:activity-buffer:' + projectListIdentity(url, token)
  const now = new Date().toISOString()
  const events = [
    'program_update.reload_started',
    'program_update.reload_requested',
    'program_update.reload_failed',
    'app.foreground',
  ]

  stored.set(
    key,
    events.map((event, index) => ({
      id: 'legacy-' + index,
      at: now,
      event,
      level: 'info',
      details: {},
    })),
  )

  const sent: ClientActivity[] = []

  installActivitySink({
    ready: () => true,
    send: async (batch) => {
      if (batch.some(({ event }) => !event.startsWith('app.'))) {
        throw new Error('日志事件格式无效')
      }

      sent.push(...batch)
    },
  })

  beginActivityContext(url, token)

  await flushActivity()

  assert.deepEqual(
    sent.map(({ event }) => event),
    [
      'app.program_update.reload_started',
      'app.program_update.reload_requested',
      'app.program_update.reload_failed',
      'app.foreground',
    ],
  )

  assert.equal(stored.has(key), false)

  assert.equal(activityLogError.value, '')
})

test('大量离线记录有界且明确标出缺口，批次保持在协议大小限制以内', async (context) => {
  environment(context)
  let ready = false
  const batches: ClientActivity[][] = []

  installActivitySink({
    ready: () => ready,
    send: async (batch) => {
      batches.push(batch)
    },
  })

  for (let index = 0; index < 650; index++) {
    recordActivity(
      'client.failure',
      { index, reason: '错误'.repeat(5000) },
      'error',
    )
  }

  ready = true

  await flushActivity()

  assert.ok(
    batches.flat().some((entry) => entry.event === 'client.buffer_overflow'),
  )

  assert.ok(Buffer.byteLength(JSON.stringify(batches[0]), 'utf8') < 65536)
})

test('日志设置仅在可见且已认证时读取，无轮询；切换文件和断线时隔离迟到响应', async (context) => {
  environment(context)

  transport.activityLogsSupported.value = true
  const visible = ref(false)
  const connected = ref(true)
  const scope = effectScope()
  const list: ActivityLogList = {
    directory: 'C:/Users/test/.coder/log',
    days: ['2026-10-31'],
    day: '2026-10-31',
    files: [
      {
        id: 'file-a',
        name: '14-46-17-000-a.log.txt',
        bytes: 100,
        modifiedAt: '',
      },
      {
        id: 'file-b',
        name: '14-47-00-000-b.log.txt',
        bytes: 200,
        modifiedAt: '',
      },
    ],
    hasMore: false,
    error: '',
  }
  const calls: string[] = []
  let finishA: ((value: ActivityLogPage) => void) | undefined

  context.mock.method(
    transport,
    'request',
    async (action: string, payload: { id?: string }) => {
      calls.push(action)

      if (action === 'logs.list') {
        return list
      }

      if (payload.id === 'file-a') {
        return new Promise<ActivityLogPage>((resolve) => {
          finishA = resolve
        })
      }

      return {
        id: payload.id,
        path: 'B',
        text: 'B content',
        offset: 0,
        nextOffset: 9,
        totalBytes: 9,
      }
    },
  )
  let logs!: ReturnType<typeof useActivityLogs>

  scope.run(() => {
    logs = useActivityLogs(
      () => visible.value,
      () => connected.value,
    )
  })

  context.after(() => scope.stop())

  assert.equal(calls.length, 0)

  visible.value = true

  await settle()

  assert.deepEqual(calls, ['logs.list', 'logs.read'])

  await logs.selectFile('file-b')

  finishA?.({
    id: 'file-a',
    path: 'A',
    text: 'late A',
    offset: 0,
    nextOffset: 6,
    totalBytes: 6,
  })

  await settle()

  assert.equal(logs.page.value?.text, 'B content')

  context.mock.timers.tick(60000)

  await settle()

  assert.equal(calls.length, 3)

  connected.value = false

  await nextTick()

  assert.equal(logs.page.value, null)

  assert.equal(logs.files.value.length, 0)
})

test('日志界面轻量预览、错误反馈及复制入口，离线和旧代理有明确状态', async () => {
  for (const platform of ['app', 'h5'] as const) {
    const selectedFiles: string[] = []
    const refreshed: unknown[] = []
    const copied: unknown[] = []
    const state = {
      days: ref(['2026-10-31', '2026-10-30']),
      day: ref('2026-10-31'),
      files: ref([
        { id: 'file1', name: '14-46-17-000-abc.log.txt', bytes: 70000 },
        { id: 'file2', name: '14-46-17-123-def.log.txt', bytes: 1000 },
      ]),
      selected: ref('file1'),
      directory: ref('C:/.coder/log'),
      page: ref({
        path: 'C:/.coder/log/file1',
        text: '"event":"connection.started"',
        offset: 1000,
      }),
      loading: ref(false),
      reading: ref(false),
      copying: ref(false),
      hasMore: ref(false),
      error: ref(''),
      storageError: ref(''),
      activityLogError: ref(''),
      supported: ref(true),
      refresh: (day?: string, more?: boolean) => refreshed.push([day, more]),
      selectFile: (id: string) => {
        selectedFiles.push(id)

        state.selected.value = id
      },
      copy: (path?: boolean) => copied.push(path),
    }
    const component = compileComponent(
      new URL(
        '../src/pages/workspace/components/settings/ActivityLogPanel.vue',
        import.meta.url,
      ),
      {
        '@/composables/useActivityLogs': { useActivityLogs: () => state },
        '@/components/AppIcon.vue': { render: () => null },
        '@/components/AppSelect.vue': { render: () => null },
        '@/components/AppScrollView.vue': {
          setup:
            (_: unknown, { slots }: { slots: { default: () => unknown } }) =>
            () =>
              h('view', slots.default()),
        },
      },
      {},
      platform,
    )
    const connected = ref(true)
    const root = node('root')
    const app = renderer().createApp({
      render: () => h(component, { connected: connected.value, visible: true }),
    })

    app.mount(root)

    try {
      assert.ok(find(root, (element) => element.text === '最新 64 KB'))

      assert.ok(
        find(
          root,
          (element) =>
            element.type === 'button' && element.text.trim() === '复制路径',
        ),
      )

      assert.ok(
        find(
          root,
          (element) =>
            element.type === 'button' && element.text.trim() === '复制预览',
        ),
      )

      assert.equal(
        find(root, (element) => element.props.class === 'log-files'),
        undefined,
      )
      const trigger = find(
        root,
        (element) => element.props['aria-label'] === '选择连接日志',
      )!

      ;(trigger.props.onClick as () => void)()

      await nextTick()

      assert.ok(find(root, (element) => element.props.class === 'log-files'))
      const option = find(
        root,
        (element) => element.props['aria-label'] === '14:46:17.123 · 1 KB',
      )!

      ;(option.props.onClick as () => void)()

      await nextTick()

      assert.deepEqual(selectedFiles, ['file2'])

      assert.equal(
        find(root, (element) => element.props.class === 'log-files'),
        undefined,
      )

      state.hasMore.value = true

      ;(trigger.props.onClick as () => void)()

      await nextTick()
      const more = find(
        root,
        (element) =>
          element.type === 'button' && element.text.trim() === '加载更多',
      )!

      ;(more.props.onClick as () => void)()

      assert.deepEqual(refreshed.at(-1), ['2026-10-31', true])
      const day = find(
        root,
        (element) => element.props['aria-label'] === '2026-10-30',
      )!

      ;(day.props.onClick as () => void)()

      assert.deepEqual(refreshed.at(-1), ['2026-10-30', undefined])

      state.day.value = '2026-10-30'

      await nextTick()

      assert.equal(
        find(root, (element) => element.props.class === 'log-files'),
        undefined,
      )

      for (const label of ['复制路径', '复制预览']) {
        const button = find(
          root,
          (element) =>
            element.type === 'button' && element.text.trim() === label,
        )!

        ;(button.props.onClick as () => void)()
      }

      assert.deepEqual(copied, [true, undefined])

      state.error.value = '读取失败'

      await nextTick()

      assert.ok(
        find(
          root,
          (element) =>
            element.props.role === 'alert' && element.text === '读取失败',
        ),
      )

      connected.value = false

      await nextTick()

      assert.ok(find(root, (element) => element.text === '连接电脑后查看日志'))

      assert.equal(
        find(root, (element) => element.props.class === 'log-preview'),
        undefined,
      )

      connected.value = true

      state.supported.value = false

      await nextTick()

      assert.ok(
        find(root, (element) => element.text === '更新电脑代理后可查看日志'),
      )
    } finally {
      app.unmount()
    }
  }
})

test('日志复制按钮悬停和按下时保持透明背景', () => {
  const source = readFileSync(
    new URL(
      '../src/pages/workspace/components/settings/ActivityLogPanel.vue',
      import.meta.url,
    ),
    'utf8',
  )

  assert.match(
    source,
    new RegExp(
      '\\.log-actions \\.text-button,\\s*\\.log-actions \\.text-button:is\\(:hover, :active\\)\\s*\\{\\s*background: var\\(--transparent\\);\\s*\\}',
    ),
  )
})

test('前端运行错误、未处理拒绝和离开页面进入日志，释放监听且不采集纯展示操作', () => {
  const source = readFileSync(
    new URL('../src/composables/useActivityLifecycle.ts', import.meta.url),
    'utf8',
  )
  const hooks: Record<string, (value?: unknown) => void> = {}
  const listeners = new Map<string, () => void>()
  const recorded: { event: string; level?: string }[] = []
  let flushed = 0
  const exports = {} as { useActivityLifecycle: () => void }
  const javascript = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  const mocks = {
    vue: {
      onBeforeUnmount: (callback: () => void) => {
        hooks.dispose = callback
      },
    },
    '@dcloudio/uni-app': {
      onError: (callback: () => void) => {
        hooks.error = callback
      },
      onUnhandledRejection: (callback: () => void) => {
        hooks.rejection = callback
      },
    },
    '../services/activityLog': {
      recordActivity: (event: string, _details: unknown, level?: string) =>
        recorded.push({ event, level }),
      flushActivity: async () => {
        flushed++
      },
    },
  }

  new Script(javascript).runInNewContext({
    exports,
    require: (id: keyof typeof mocks) => mocks[id],
    window: {
      addEventListener: (event: string, callback: () => void) =>
        listeners.set(event, callback),
      removeEventListener: (event: string) => listeners.delete(event),
    },
  })

  exports.useActivityLifecycle()

  assert.equal(recorded.length, 0)

  assert.deepEqual([...listeners.keys()], ['pagehide'])

  hooks.error('runtime failure')

  hooks.rejection({ reason: new Error('async failure') })

  listeners.get('pagehide')!()

  assert.deepEqual(recorded, [
    { event: 'client.runtime_error', level: 'error' },
    { event: 'client.unhandled_rejection', level: 'error' },
    { event: 'app.page_hidden', level: undefined },
  ])

  assert.equal(flushed, 1)

  hooks.dispose()

  assert.equal(listeners.size, 0)
})
