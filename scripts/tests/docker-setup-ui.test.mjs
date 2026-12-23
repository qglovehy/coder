import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { chromium } from 'playwright-core'
import { startDockerServer } from '../docker-server.mjs'

test(
  'Docker 首次连接只校验口令，保留备份导入',
  { timeout: 60000 },
  async (context) => {
    const workbench = createServer((_, response) => response.end('CodeR'))

    await new Promise((ready) => workbench.listen(0, '127.0.0.1', ready))

    context.after(() => workbench.close())

    const app = await startDockerServer({
      port: 0,
      host: '127.0.0.1',
      token: 'test-secret',
      webPort: workbench.address().port,
      page: fileURLToPath(new URL('../../docker/setup.html', import.meta.url)),
      script: fileURLToPath(new URL('../../docker/setup.js', import.meta.url)),
      style: fileURLToPath(new URL('../../docker/setup.css', import.meta.url)),
      configured: () => false,
    })

    context.after(() => {
      app.closeAllConnections()

      app.close()
    })

    const browser = await chromium.launch({
      headless: true,
      ...(process.platform === 'win32' ? { channel: 'msedge' } : {}),
    })

    context.after(() => browser.close())

    const page = await browser.newPage({
      viewport: { width: 320, height: 760 },
    })
    const origin = 'http://127.0.0.1:' + app.address().port
    const workspace = origin + '/?workspace=1#/pages/workspace/index'
    const token = page.getByLabel('连接口令')
    const enter = page.getByRole('button', { name: '进入 CodeR', exact: true })

    const copy = page.getByRole('button', { name: '复制 Docker 口令查看命令' })
    const command = 'docker compose exec -T coder coder token'

    await page.goto(origin)

    assert.equal(await token.getAttribute('type'), 'password')

    await token.fill('test-secret')

    await page.getByRole('button', { name: '显示口令' }).press('Space')

    assert.equal(await token.getAttribute('type'), 'text')

    assert.equal(await token.inputValue(), 'test-secret')

    await page.getByRole('button', { name: '隐藏口令' }).click()

    assert.equal(await token.getAttribute('type'), 'password')

    assert.equal(await token.inputValue(), 'test-secret')

    assert.equal(await page.locator('#token-command').innerText(), command)

    assert.equal(await copy.locator('svg').count(), 1)

    assert.equal(
      await copy.evaluate((button) => button.scrollWidth <= button.clientWidth),
      true,
    )

    await page
      .context()
      .grantPermissions(['clipboard-read', 'clipboard-write'], { origin })

    await copy.click()

    await page.getByText('命令已复制').waitFor()

    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      command,
    )

    await page.evaluate(() => navigator.clipboard.writeText(''))

    const httpOrigin = 'http://coder.test'

    await page.route(httpOrigin + '/**', async (route) => {
      const response = await route.fetch({
        url: route.request().url().replace(httpOrigin, origin),
      })

      await route.fulfill({ response })
    })

    await page.goto(httpOrigin)

    assert.equal(await page.evaluate(() => window.isSecureContext), false)

    await copy.click()

    await page.getByText('命令已复制').waitFor()

    await page.goto(origin)

    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      command,
    )

    assert.equal(await page.locator('button[type="submit"]').count(), 1)

    await token.fill('invalid')

    await enter.click()

    await page.getByText('连接口令无效').waitFor()

    assert.equal(page.url(), origin + '/')

    await token.fill('test-secret')

    await token.press('Enter')

    await page.waitForURL(workspace)

    await page.goto(origin + '/setup')

    assert.equal(await page.locator('input[accept*=".yaml"]').count(), 0)

    assert.equal(await page.getByLabel('Clash 订阅地址').count(), 0)

    assert.equal(
      await page.getByRole('button', { name: '导入配置备份' }).count(),
      1,
    )
  },
)
