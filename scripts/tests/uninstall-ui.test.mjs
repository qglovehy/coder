import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'

const source = readFileSync(
  new URL('../installer/uninstall.js', import.meta.url),
  'utf8',
)

/** 执行实际卸载页脚本，以受控接口和定时器验证选择、提交及失败反馈。
 * @param handler 接口响应和异常的模拟实现。
 * @param options 浏览器是否拒绝脚本关闭当前标签页。
 */
async function page(handler, options = {}) {
  const elements = Object.fromEntries(
    [
      'keep-config',
      'uninstall',
      'cancel',
      'feedback',
      'detail',
      'config-summary',
      'workspace',
      'directory',
      'title',
    ].map((id) => [
      id,
      {
        checked: id === 'keep-config',
        disabled: id === 'uninstall',
        hidden: false,
        className: '',
        textContent: '',
        listeners: {},
        /** 记录页面注册的真实交互处理器。
         * @param type DOM 事件名称。
         * @param callback 页面事件处理函数。
         */
        addEventListener(type, callback) {
          this.listeners[type] = callback
        },
      },
    ]),
  )
  const timers = []
  const requests = []
  const destinations = []
  let closed = false
  const browserWindow = {
    closed: false,
    close: () => {
      if (!options.closeBlocked) {
        closed = true

        browserWindow.closed = true
      }
    },
  }

  new Script(source).runInNewContext({
    document: { getElementById: (id) => elements[id] },
    location: {
      hash: '#fixture-only-token',
      pathname: '/',
      replace: (url) => destinations.push(url),
    },
    sessionStorage: { setItem: () => {}, getItem: () => '' },
    history: { replaceState: () => {} },
    AbortSignal,
    setTimeout: (callback) => timers.push(callback),
    window: browserWindow,
    fetch: async (path, options) => {
      requests.push({ path, options })
      const result = await handler(path, options)

      return { ok: true, json: async () => result }
    },
  })

  await new Promise((ready) => setImmediate(ready))

  return { elements, timers, requests, destinations, closed: () => closed }
}

test('卸载页默认保留配置，取消勾选明确显示删除后果，提交期间防重复和取消，成功停止轮询', async () => {
  let status = 'ready'
  let release
  const gate = new Promise((ready) => {
    release = ready
  })
  const app = await page(async (path) => {
    if (path === '/uninstall') {
      await gate

      return {}
    }

    return {
      status,
      workspace: 'D:/My App',
      directory: 'D:/private/.coder',
      detail: status === 'completed' ? '卸载完成' : '',
    }
  })
  const { elements, timers } = app

  assert.equal(elements['keep-config'].checked, true)

  assert.equal(elements.uninstall.disabled, false)

  assert.equal(elements.cancel.className, '')

  assert.equal(elements.workspace.textContent, 'D:/My App')

  elements['keep-config'].checked = false

  elements['keep-config'].listeners.change()

  assert.equal(elements.uninstall.textContent, '卸载并删除配置')

  assert.match(elements['config-summary'].textContent, new RegExp('无法恢复'))
  const pending = elements.uninstall.listeners.click()

  await elements.uninstall.listeners.click()

  await elements.cancel.listeners.click()

  assert.equal(elements.cancel.disabled, true)

  assert.equal(
    app.requests.filter((item) => item.path === '/uninstall').length,
    1,
  )

  assert.deepEqual(
    JSON.parse(
      app.requests.find((item) => item.path === '/uninstall').options.body,
    ),
    { keepConfig: false },
  )

  assert.equal(app.closed(), false)

  release()

  await pending

  status = 'completed'

  await timers.shift()()

  assert.equal(elements.title.textContent, '卸载完成')

  assert.equal(elements.uninstall.hidden, true)

  assert.equal(elements.cancel.textContent, '完成')

  assert.equal(elements.cancel.className, 'primary uninstall-complete')

  assert.equal(elements.cancel.disabled, false)

  assert.equal(timers.length, 0)

  await elements.cancel.listeners.click()

  assert.equal(app.closed(), true)

  assert.equal(app.requests.at(-1).path, '/close')

  assert.equal(
    app.requests.filter((item) => item.path === '/uninstall').length,
    1,
  )
})

test('服务停止失败显示后端原因并允许重试，取消仅关闭页面不提交卸载', async () => {
  const app = await page(async (path) =>
    path === '/state'
      ? {
          status: 'failed',
          detail: '文件被其他程序占用',
          workspace: 'fixture',
          directory: 'private',
        }
      : {},
  )

  assert.equal(app.elements.detail.textContent, '文件被其他程序占用')

  assert.equal(app.elements.uninstall.disabled, false)

  await app.elements.cancel.listeners.click()

  assert.equal(app.closed(), true)

  assert.equal(
    app.requests.some((item) => item.path === '/uninstall'),
    false,
  )

  await app.timers.shift()()

  assert.equal(app.requests.length, 2)
})

test('提交断线不会伪造成功，显示异常并恢复操作，后续状态仍可报告实际卸载进度', async () => {
  let status = 'ready'
  const app = await page(async (path) => {
    if (path === '/uninstall') {
      status = 'removing'

      throw new Error('fixture network interrupted')
    }

    return { status, workspace: 'fixture', directory: 'private', detail: '' }
  })

  await app.elements.uninstall.listeners.click()

  assert.match(
    app.elements.detail.textContent,
    new RegExp('network interrupted'),
  )

  assert.notEqual(app.elements.title.textContent, '卸载完成')

  await app.timers.shift()()

  assert.equal(app.elements.uninstall.disabled, true)

  assert.equal(app.elements.cancel.disabled, true)
})

for (const closeBlocked of [false, true]) {
  test(
    '卸载完成点击完成后退出页面，即使服务已关闭；浏览器拦截关闭：' +
      closeBlocked,
    async () => {
      const app = await page(
        async (path) => {
          if (path === '/close') {
            throw new Error('卸载服务已经退出')
          }

          return {
            status: 'completed',
            workspace: 'fixture',
            directory: 'private',
          }
        },
        { closeBlocked },
      )

      await app.elements.cancel.listeners.click()

      await app.elements.cancel.listeners.click()

      assert.equal(
        app.requests.filter((item) => item.path === '/close').length,
        1,
      )

      await app.timers.shift()()

      assert.equal(app.closed(), !closeBlocked)

      assert.deepEqual(app.destinations, closeBlocked ? ['about:blank'] : [])
    },
  )
}

test('卸载前取消但关闭服务失败时保留操作并可重试，不误关闭页面', async () => {
  const app = await page(async (path) => {
    if (path === '/close') {
      throw new Error('fixture close failed')
    }

    return { status: 'ready', workspace: 'fixture', directory: 'private' }
  })

  await app.elements.cancel.listeners.click()

  assert.equal(app.elements.cancel.disabled, false)

  assert.equal(app.elements.cancel.hidden, false)

  assert.equal(app.elements.detail.textContent, '关闭未完成，请重试。')

  assert.equal(app.closed(), false)

  assert.deepEqual(app.destinations, [])

  await app.elements.cancel.listeners.click()

  assert.equal(app.requests.filter((item) => item.path === '/close').length, 2)
})
