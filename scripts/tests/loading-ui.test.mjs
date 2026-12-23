import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createContext, Script } from 'node:vm'

/** 执行实际加载页脚本，隔离导航、定时器和启动接口。
 * @param request 根据路径和请求选项返回模拟接口响应。
 */
async function fixture(request) {
  const elements = { detail: {}, details: {} }
  const timers = new Map()
  const calls = []
  const navigations = []
  let timerId = 0
  const context = createContext({
    document: { getElementById: (id) => elements[id] },
    location: {
      hash: '#fixture-token',
      pathname: '/loading',
      replace: (url) => navigations.push(url),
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

      assert.equal(options.headers['X-CodeR-Setup'], 'fixture-token')

      return { ok: true, json: async () => request(path, options) }
    },
  })

  new Script(
    readFileSync(new URL('../installer/loading.js', import.meta.url), 'utf8'),
  ).runInContext(context)

  await new Promise((resolve) => setImmediate(resolve))

  return {
    elements,
    calls,
    navigations,
    timers,
    run: (code) => new Script(code).runInContext(context),
  }
}

test('加载页等待后台退出，再在同一页进入工作台，跳转后不再轮询', async () => {
  const state = { status: 'running', step: 0, workerRunning: true }
  const app = await fixture((path, options) => {
    if (path === '/open') {
      assert.equal(options.method, 'POST')

      return { url: 'http://127.0.0.1:9006/#/fixture' }
    }

    return { ...state }
  })

  assert.equal(app.elements.detail.textContent, '正在准备启动环境…')

  assert.equal(app.elements.details.href, '/#fixture-token')

  assert.deepEqual(app.calls, ['/state'])

  assert.equal([...app.timers.values()][0].delay, 400)

  state.status = 'completed'

  state.step = 6

  await app.run('poll()')

  assert.deepEqual(app.navigations, [])

  assert.equal(app.calls.includes('/open'), false)

  state.workerRunning = false

  app.timers.clear()

  await app.run('poll()')

  assert.deepEqual(app.navigations, ['http://127.0.0.1:9006/#/fixture'])

  assert.equal(app.timers.size, 0)
})

for (const status of ['failed', 'waiting-git']) {
  test(`加载页遇到 ${status} 时同页转入可重试安装页，保留授权令牌`, async () => {
    const app = await fixture(() => ({ status }))

    assert.deepEqual(app.navigations, ['/#fixture-token'])

    assert.deepEqual(app.calls, ['/state'])

    assert.equal(app.timers.size, 0)
  })
}

for (const failure of ['/state', '/open']) {
  test(`加载页 ${failure} 暂时失败后可恢复，不误跳转或重复启动安装`, async () => {
    let failed = true
    const app = await fixture((path) => {
      if (path === failure && failed) {
        throw new Error('fixture temporary failure')
      }

      return path === '/state'
        ? { status: 'completed', workerRunning: false }
        : { url: 'http://127.0.0.1:9006/#/fixture' }
    })

    assert.deepEqual(app.navigations, [])

    assert.match(app.elements.detail.textContent, new RegExp('正在重试'))

    assert.equal([...app.timers.values()][0].delay, 1000)

    failed = false

    await app.run('poll()')

    assert.deepEqual(app.navigations, ['http://127.0.0.1:9006/#/fixture'])

    assert.equal(
      app.calls.some((path) => path.startsWith('/start')),
      false,
    )
  })
}

test('加载页状态请求超时会释放请求并显示重试入口', async () => {
  const app = await fixture(
    (path, options) =>
      new Promise((resolve, reject) => {
        options.signal.addEventListener('abort', () =>
          reject(new Error('fixture timeout')),
        )
      }),
  )
  const timeout = [...app.timers.values()].find((timer) => timer.delay === 5000)

  timeout.callback()

  await new Promise((resolve) => setImmediate(resolve))

  assert.match(app.elements.detail.textContent, new RegExp('正在重试'))

  assert.equal(
    [...app.timers.values()].some((timer) => timer.delay === 5000),
    false,
  )

  assert.equal(
    [...app.timers.values()].some((timer) => timer.delay === 1000),
    true,
  )

  assert.deepEqual(app.navigations, [])
})
