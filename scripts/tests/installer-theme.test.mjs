import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { Script } from 'node:vm'
import { startInstaller } from '../installer-server.mjs'

const script = new Script(
  readFileSync(new URL('../installer/theme.js', import.meta.url), 'utf8'),
)

test('安装与启动页使用工作台主题，手动模式忽略系统变化，系统模式持续跟随', () => {
  for (const modern of [true, false]) {
    const root = { dataset: {} }
    const document = { cookie: 'coder-theme=light', documentElement: root }
    const system = { matches: true }
    let updateSystem
    let refresh
    const attach = (first, second) => {
      updateSystem = modern ? second : first
    }

    script.runInNewContext({
      document,
      window: {
        matchMedia: () =>
          Object.assign(
            system,
            modern ? { addEventListener: attach } : { addListener: attach },
          ),
      },
      setInterval: (callback) => {
        refresh = callback
      },
    })

    assert.equal(root.dataset.theme, 'light')

    updateSystem()

    assert.equal(root.dataset.theme, 'light')

    document.cookie = 'another=value; coder-theme=system'

    refresh()

    assert.equal(root.dataset.theme, 'dark')

    system.matches = false

    updateSystem()

    assert.equal(root.dataset.theme, 'light')

    document.cookie = 'coder-theme=dark'

    refresh()

    assert.equal(root.dataset.theme, 'dark')

    for (const value of [
      '',
      'coder-theme=broken',
      'coder-theme=light-malformed',
    ]) {
      document.cookie = value

      refresh()

      assert.equal(root.dataset.theme, 'dark')
    }

    Object.defineProperty(document, 'cookie', {
      /** 模拟浏览器禁止读取 Cookie 的场景。 */
      get() {
        throw new Error('Cookies unavailable')
      },
    })

    assert.doesNotThrow(refresh)

    assert.equal(root.dataset.theme, 'dark')
  }
})

test('启动页无列表序号，提供同一份描线 SVG 和绘制前应用主题的脚本，接口仍需鉴权', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-installer-theme-'))
  const app = await startInstaller({ directory, openBrowser: false })

  context.after(() => {
    app.server.closeAllConnections()

    app.server.close()

    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))

    rmSync(directory, { recursive: true, force: true })
  })
  const loading = await fetch(app.origin + '/loading').then((response) =>
    response.text(),
  )

  assert.doesNotMatch(loading, new RegExp('<(?:ol|li)(?:\\s|>)|step-dot'))

  assert.match(loading, new RegExp('class="launch-copy"'))

  assert.doesNotMatch(
    loading,
    new RegExp('launch-caption|正在完成最后准备|hue-rotate'),
  )

  assert.match(
    loading,
    new RegExp('class="launch-logo"[\\s\\S]*src="\\/coder-logo.svg"'),
  )

  for (const path of ['/', '/loading']) {
    const html = await fetch(app.origin + path).then((response) =>
      response.text(),
    )

    assert.ok(html.indexOf('/theme.js') < html.indexOf('/installer.css'))
  }
  const svg = await fetch(app.origin + '/coder-logo.svg')

  assert.match(svg.headers.get('content-type'), new RegExp('image\\/svg\\+xml'))

  assert.equal(
    await svg.text(),
    readFileSync(
      new URL('../../apps/mobile/src/static/coder-logo.svg', import.meta.url),
      'utf8',
    ),
  )
  const theme = await fetch(app.origin + '/theme.js')

  assert.equal(theme.status, 200)

  assert.equal((await fetch(app.origin + '/state')).status, 403)
})
