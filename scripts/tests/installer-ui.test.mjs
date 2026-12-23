import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createContext, Script } from 'node:vm'

/** 运行实际安装页脚本，隔离本机操作并记录请求和页面交互。
 * @param request 可替换的安装接口，用于重现失败及延迟响应。
 * @param initial 首次轮询返回的安装状态。
 */
async function fixture(request, initial = {}) {
  const elements = Object.fromEntries(
    [
      'primary',
      'secondary',
      'detail',
      'directory',
      'directory-tooltip',
      'directory-hint',
      'title',
      'logs',
      'log-panel',
      'log-content',
      'close-logs',
    ].map((id) => [
      id,
      {
        textContent: '',
        disabled: false,
        checked: true,
        hidden: false,
        addEventListener: (event, listener) => {
          elements[id][event] = listener
        },
      },
    ]),
  )
  const steps = Array.from({ length: 5 }, () => {
    const parts = { '.step-dot': {}, '.step-state': {}, '.step-label': {} }

    return { className: '', querySelector: (selector) => parts[selector] }
  })
  const timers = new Map()
  const calls = []
  let timerId = 0
  const state = {
    status: 'ready',
    step: -1,
    detail: '准备安装',
    directory: 'fixture',
    ...initial,
  }
  const context = createContext({
    document: {
      getElementById: (id) => elements[id],
      querySelectorAll: () => steps,
      querySelector: (selector) => (elements[selector] ||= { textContent: '' }),
    },
    location: {
      hash: '#test-token',
      pathname: '/',
      replace: (url) => calls.push(url),
    },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    history: { replaceState: () => {} },
    AbortController,
    setTimeout: (callback, delay) => {
      timers.set(++timerId, { callback, delay })

      return timerId
    },
    clearTimeout: (id) => timers.delete(id),
    fetch: async (path, options) => {
      calls.push(path)

      assert.equal(options.headers['X-CodeR-Setup'], 'test-token')

      return path === '/state'
        ? { ok: true, json: async () => ({ ...state }) }
        : request(path, options)
    },
  })

  new Script(
    readFileSync(new URL('../installer/installer.js', import.meta.url), 'utf8'),
  ).runInContext(context)

  await new Promise((resolve) => setImmediate(resolve))

  return {
    elements,
    steps,
    state,
    calls,
    timers,
    run: (code) => new Script(code).runInContext(context),
  }
}

test('安装页打开后自动安装一次，完成后在同页进入工作台', async () => {
  const app = await fixture(
    async (path) => ({
      ok: true,
      json: async () =>
        path === '/open' ? { url: 'http://127.0.0.1:9006/#/' } : {},
    }),
    { autoStart: true },
  )

  assert.ok(app.calls.includes('/start'))

  await app.run('poll()')

  assert.equal(app.calls.filter((path) => path.startsWith('/start')).length, 1)

  app.state.status = 'completed'

  app.state.step = 6

  await app.run('poll()')

  await app.run('poll()')

  assert.equal(app.calls.filter((path) => path === '/open').length, 1)

  assert.ok(app.calls.includes('http://127.0.0.1:9006/#/'))
})

test('自动启动失败后保留错误且恢复按钮，轮询不会不断重复提交安装', async () => {
  const app = await fixture(
    async () => {
      throw new Error('安装进程启动失败')
    },
    { autoStart: true },
  )

  assert.equal(app.elements.primary.disabled, false)

  await app.run('poll()')

  assert.equal(app.calls.filter((path) => path.startsWith('/start')).length, 1)

  assert.equal(app.elements.detail.textContent, '安装进程启动失败')

  await app.elements.primary.click()

  assert.equal(app.calls.filter((path) => path.startsWith('/start')).length, 2)
})

for (const initial of [{ autoStart: false }, {}]) {
  test(
    '安装完成自动进入 CodeR，不依赖自动安装标记：' + JSON.stringify(initial),
    async () => {
      const app = await fixture(
        async () => ({
          ok: true,
          json: async () => ({ url: 'http://127.0.0.1:9006/#/workspace' }),
        }),
        { ...initial, status: 'completed', step: 6, workerRunning: false },
      )

      assert.deepEqual(app.calls, [
        '/state',
        '/open',
        'http://127.0.0.1:9006/#/workspace',
      ])

      assert.equal(app.timers.size, 0)

      await app.elements.primary.click()

      assert.equal(app.calls.filter((path) => path === '/open').length, 1)
    },
  )
}

test('安装完成先等待工作进程退出，打开失败后自动重试，成功后停止轮询', async () => {
  let attempts = 0
  const app = await fixture(
    async () => {
      attempts++

      if (attempts === 1) {
        throw new Error('工作台连接暂时不可用')
      }

      return {
        ok: true,
        json: async () => ({ url: 'http://127.0.0.1:9006/#/' }),
      }
    },
    { status: 'completed', step: 6, workerRunning: true },
  )

  assert.equal(attempts, 0)

  app.state.workerRunning = false

  await app.run('poll()')

  assert.equal(attempts, 1)

  assert.equal(app.elements.detail.textContent, '工作台连接暂时不可用')

  assert.equal(app.elements.primary.disabled, false)

  assert.ok(app.timers.size > 0)

  app.timers.clear()

  await app.run('poll()')

  assert.equal(attempts, 2)

  assert.ok(app.calls.includes('http://127.0.0.1:9006/#/'))

  assert.equal(app.timers.size, 0)
})

test('自动打开 CodeR 期间轮询和点击不会重复提交', async () => {
  let finish
  const app = await fixture(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
    { status: 'completed', step: 6 },
  )

  assert.equal(app.elements.primary.disabled, true)

  await app.elements.primary.click()

  await app.run('poll()')

  assert.equal(app.calls.filter((path) => path === '/open').length, 1)

  finish({ ok: true, json: async () => ({ url: 'http://127.0.0.1:9006/#/' }) })

  await new Promise((resolve) => setImmediate(resolve))

  assert.ok(app.calls.includes('http://127.0.0.1:9006/#/'))
})

test('安装提交期间防止重复点击，失败后可以再次操作', async () => {
  let finish
  const app = await fixture(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )

  const pending = app.elements.primary.click()

  assert.equal(app.elements.primary.disabled, true)

  await app.elements.primary.click()

  assert.equal(app.calls.filter((path) => path.startsWith('/start')).length, 1)

  assert.ok(app.calls.includes('/start'))

  finish({ ok: false })

  await pending

  assert.equal(app.elements.primary.disabled, false)

  await app.run('poll()')

  assert.match(app.elements.detail.textContent, new RegExp('操作未完成'))
})

test('安装接口超时后释放按钮并允许重试，不会永久等待', async () => {
  const app = await fixture(
    (path, options) =>
      new Promise((resolve, reject) => {
        options.signal.addEventListener('abort', () =>
          reject(new Error('请求超时')),
        )
      }),
  )
  const pending = app.elements.primary.click()
  const timeout = [...app.timers.values()].find(
    (timer) => timer.delay === 15000,
  )

  timeout.callback()

  await pending

  assert.equal(app.elements.primary.disabled, false)

  assert.equal(app.elements.detail.textContent, '请求超时')
})

test('查看日志直接在页面展示服务错误，不依赖系统文件夹打开，支持刷新与收起', async () => {
  let reads = 0
  const app = await fixture(
    async (path, options) => {
      assert.equal(path, '/logs')

      assert.equal(options.method, 'GET')

      reads += 1

      return {
        ok: true,
        json: async () => ({
          logs: [{ name: '网页服务', content: '9006 被其他应用占用 <script>' }],
        }),
      }
    },
    { status: 'failed', step: 4 },
  )

  await app.elements.logs.click()

  assert.equal(app.elements['log-panel'].hidden, false)

  assert.equal(
    app.elements['log-content'].textContent,
    '【网页服务】\n9006 被其他应用占用 <script>',
  )

  await app.run('poll()')

  assert.match(app.elements['log-content'].textContent, new RegExp('9006'))

  await app.elements.logs.click()

  assert.equal(reads, 2)

  app.elements['close-logs'].click()

  assert.equal(app.elements['log-panel'].hidden, true)

  assert.equal(app.elements.logs.textContent, '查看日志')
})

test('日志读取失败持续显示错误，轮询不会覆盖且按钮允许重试', async () => {
  const app = await fixture(
    async () => {
      throw new Error('连接中断')
    },
    { status: 'failed', step: 4 },
  )

  await app.elements.logs.click()

  await app.run('poll()')

  assert.equal(
    app.elements['log-content'].textContent,
    '无法读取日志：连接中断',
  )

  assert.equal(app.elements.logs.disabled, false)
})
