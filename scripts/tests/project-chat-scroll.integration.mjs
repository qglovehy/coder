import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { WebSocketServer } from 'ws'

const origin = process.env.CODER_H5_TEST_URL || 'http://127.0.0.1:9006'
const desktopHost = process.env.CODER_TEST_DESKTOP_HOST

/** 用临时用户目录启动真实桌面窗口，调试连接只开放在本机。
 * @param url 使用测试项目数据的工作区地址。
 * @param context 当前测试，负责关闭窗口和清理临时目录。
 */
async function openDesktopPage(url, context) {
  const listener = createServer()

  await new Promise((resolve, reject) => {
    listener.once('error', reject).listen(0, '127.0.0.1', resolve)
  })
  const { port } = listener.address()

  await new Promise((resolve) => listener.close(resolve))
  const profile = await mkdtemp(join(tmpdir(), 'coder-desktop-scroll-'))
  const child = spawn(desktopHost, [profile], {
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        '--remote-debugging-address=127.0.0.1 --remote-debugging-port=' + port,
    },
    stdio: ['pipe', 'ignore', 'ignore'],
    windowsHide: true,
  })
  const exited = new Promise((resolve) => {
    child.once('exit', resolve).once('error', resolve)
  })
  let browser

  context.after(async () => {
    await browser?.close()

    child.kill()

    await exited

    await rm(profile, { recursive: true, force: true, maxRetries: 10 })
  })

  await new Promise((resolve, reject) => {
    child.once('spawn', resolve).once('error', reject)
  })

  child.stdin.end(url.href)
  const endpoint = 'http://127.0.0.1:' + port
  const deadline = Date.now() + 12000

  while (Date.now() < deadline) {
    const response = await fetch(endpoint + '/json/version').catch(() => null)

    if (response?.ok) {
      const { webSocketDebuggerUrl } = await response.json()

      browser = await chromium.connectOverCDP(webSocketDebuggerUrl)
      const [webview] = browser.contexts()

      return webview.pages()[0] || (await webview.waitForEvent('page'))
    }

    await delay(150)
  }

  throw new Error('桌面 WebView2 测试窗口未就绪')
}

test('项目会话接近底部时仍完整显示最终提醒卡片，翻历史后可回到最新', async (context) => {
  const project = {
    id: 'calculator',
    name: '计算器',
    path: 'D:\\fixture\\calculator',
  }
  const report = {
    id: 'report',
    type: 'agentMessage',
    text: '已检查项目页面。\n\n'.repeat(30) + '测试已在本地运行。',
  }
  const turn = {
    id: 'project-turn',
    status: 'inProgress',
    items: [
      { id: 'prompt', type: 'userMessage', text: '检查计算器页面' },
      report,
    ],
  }
  const thread = {
    id: 'calculator-chat',
    projectId: project.id,
    name: '检查计算器页面',
    turns: [turn],
    running: true,
    updatedAt: Date.now(),
  }
  const replies = {
    'device.status': {
      cliProvider: 'codex',
      cliProviders: ['codex'],
      capabilities: ['thread.read'],
    },
    'project.list': [project],
    'project.chat': project,
    'thread.list': { threads: [thread], nextCursor: null },
    'thread.resume': { thread, approvals: [], questions: [] },
    'thread.read': { thread, approvals: [], questions: [] },
    'model.list': [],
    'usage.read': { buckets: [], fetchedAt: Date.now() },
  }
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })

  await new Promise((resolve, reject) =>
    server.once('listening', resolve).once('error', reject),
  )

  context.after(() => {
    for (const socket of server.clients) {
      socket.terminate()
    }

    return new Promise((resolve) => server.close(resolve))
  })

  server.on('connection', (socket) => {
    socket.on('message', (raw) => {
      const { action, requestId } = JSON.parse(raw)

      socket.send(
        JSON.stringify({
          version: 1,
          type: 'response',
          requestId,
          action,
          payload: replies[action] ?? {},
        }),
      )
    })
  })

  /** 通过电脑连接发送与项目会话同格式的消息事件。
   * @param action 电脑发出的事件名。
   * @param payload 当前会话的事件数据。
   */
  function publish(action, payload) {
    for (const socket of server.clients) {
      socket.send(
        JSON.stringify({ version: 1, type: 'event', action, payload }),
      )
    }
  }

  const url = new URL(origin)

  url.hash =
    '/pages/workspace/index?' +
    new URLSearchParams({
      localSetup: JSON.stringify({
        port: server.address().port,
        token: 'project-scroll-fixture',
      }),
    })

  const size = desktopHost
    ? { width: 1462, height: 847 }
    : { width: 1614, height: 903 }
  let page

  if (desktopHost) {
    page = await openDesktopPage(url, context)

    await page.setViewportSize(size)

    await page.waitForURL((target) => target.origin === url.origin)

    assert.match(
      await page.evaluate(() => navigator.userAgent),
      new RegExp('CodeRDesktop/1'),
    )
  } else {
    const browser = await chromium.launch({
      executablePath: process.env.CODER_TEST_CHROME,
    })

    context.after(() => browser.close())

    page = await browser.newPage({ viewport: size, colorScheme: 'dark' })

    await page.goto(url.href)
  }

  await page.locator('.omni-greeting').waitFor()

  const settings = page
    .getByRole('group', { name: '小R全能模式功能' })
    .getByRole('button', { name: '打开设置', exact: true })
  const settingsDialog = page.getByRole('dialog', { name: '设置', exact: true })

  await settings.click()

  await settingsDialog
    .getByRole('button', { name: '玻璃质感', exact: true })
    .click()

  await settingsDialog.locator('[aria-label="关闭设置"]').click()

  await settingsDialog.waitFor({ state: 'hidden' })

  publish('thread.status', {
    threadId: thread.id,
    projectId: project.id,
    running: true,
  })

  await page.getByRole('button', { name: '会话进展', exact: true }).click()

  await page
    .getByRole('region', { name: '项目进展' })
    .getByRole('button', { name: new RegExp(project.name) })
    .click()

  await page
    .locator('.omni-thread-heading')
    .getByText(thread.name, { exact: true })
    .waitFor()

  await page.getByText('测试已在本地运行。', { exact: true }).waitFor()
  const viewport = page.locator('.chat-viewport')
  const jump = page.locator('.jump-latest')

  const hiddenJump = jump.and(page.locator('[aria-hidden="true"]'))

  await hiddenJump.waitFor({ state: 'attached' })

  await hiddenJump.waitFor({ state: 'hidden' })

  await viewport.evaluate((element) => {
    element.scrollTop -= 12
  })

  await jump.and(page.locator('[aria-hidden="false"]')).waitFor()

  const fill = () =>
    jump.evaluate((button) => {
      const style = getComputedStyle(button)

      return {
        background: style.backgroundImage,
        filter: style.backdropFilter,
      }
    })
  const glass = await fill()

  assert.equal(glass.filter, 'blur(16px) saturate(1.8)')

  assert.notEqual(glass.background, 'none')

  await jump.hover()

  assert.deepEqual(await fill(), glass)

  const delta =
    '\n\n' +
    Array(4).fill('网页已打开，正在检查显示和输入操作。').join('\n\n') +
    '\n\n本地检查已完成。'

  publish('turn.delta', {
    threadId: thread.id,
    turnId: turn.id,
    itemId: report.id,
    delta,
  })

  await page.getByText('本地检查已完成。', { exact: true }).waitFor()

  report.text += delta

  report.text +=
    '\n\n页面已加载，可以开始检查。\n\n' +
    '已经记录了页面结果和本地服务状态。\n\n' +
    '下面是接下来需要确认的事项。\n\n' +
    '```coder-mixed-v1\n' +
    JSON.stringify({
      type: 'notice',
      title: '需要你决定',
      text: '请确认是否继续检查页面。\n确认后会提供结果。\n也可以先查看本次检查记录。',
      tone: 'info',
    }) +
    '\n```'

  turn.status = 'completed'

  thread.running = false

  publish('turn.completed', { threadId: thread.id, turnId: turn.id, turn })
  const notice = viewport
    .locator('.app-notice')
    .filter({ hasText: '需要你决定' })

  await notice.waitFor()

  await page.waitForFunction(
    () => {
      const viewport = document.querySelector('.chat-viewport')
      const card = viewport?.querySelector('.app-notice')

      if (!viewport || !card) {
        return false
      }
      const frame = viewport.getBoundingClientRect()
      const bounds = card.getBoundingClientRect()

      return bounds.top >= frame.top && bounds.bottom <= frame.bottom
    },
    undefined,
    { timeout: 3000 },
  )

  await viewport.evaluate((element) => {
    element.scrollTop -= 150
  })

  await jump.click()

  await hiddenJump.waitFor({ state: 'attached' })

  await hiddenJump.waitFor({ state: 'hidden' })

  const bounds = await notice.boundingBox()
  const frame = await page.locator('.chat-scroll-frame').boundingBox()

  assert.ok(
    bounds.y >= frame.y && bounds.y + bounds.height <= frame.y + frame.height,
  )

  const header = await page.locator('.omni-header').evaluate((element) => {
    const surface = getComputedStyle(element, '::before')

    return {
      filter: surface.backdropFilter,
      background: surface.backgroundColor,
    }
  })

  assert.equal(header.filter, 'blur(14px) saturate(1.25)')

  assert.match(header.background, new RegExp('[,/]\\s*0\\.74\\s*\\)$'))

  if (process.env.CODER_TEST_CHAT_SCREENSHOT) {
    await mkdir('.cache/omni-ui', { recursive: true })

    await page.screenshot({
      path: desktopHost
        ? '.cache/omni-ui/project-completed-notice-desktop.png'
        : '.cache/omni-ui/project-completed-notice.png',
    })
  }
})
