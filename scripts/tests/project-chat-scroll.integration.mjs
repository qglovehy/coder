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
      capabilities: ['thread.read', 'device.memory', 'device.processMemory', 'device.temperature'],
    },
    'device.resourceMonitorStatus': { enabled: true, intervalSeconds: 30 },
    'device.battery': { status: 'available', percent: 54, charging: false, pluggedIn: false, updatedAt: Date.now() },
    'device.temperature': {
      status: 'available', source: 'libre-hardware-monitor', celsius: 47, sensors: [],
      alertCelsius: 80, recoveryCelsius: 70, updatedAt: Date.now(),
    },
    'device.memory': {
      totalBytes: 32 * 1024 ** 3,
      availableBytes: 16 * 1024 ** 3,
      updatedAt: Date.now(),
      network: {
        receivedBytes: 1100000,
        sentBytes: 1700000,
        downloadBytesPerSecond: 203400,
        uploadBytesPerSecond: 1300000,
      },
    },
    'device.processMemory': {
      hostTop: [],
      coderTop: null,
      sessions: [{
        threadId: thread.id,
        title: thread.name,
        provider: 'codex',
        memory: { pid: 12345, rssBytes: 107 * 1024 ** 2, scope: 'shared' },
      }],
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
  const resourceReads = { 'device.battery': 0, 'device.temperature': 0, 'device.memory': 0 }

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

      if (Object.hasOwn(resourceReads, action)) {
        resourceReads[action]++
      }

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
  const memory = page.locator('.omni-session-memory', { hasText: '内存：107.0 MiB' })

  await memory.waitFor({ timeout: 10000 })
  const battery = page.locator('.omni-device .computer-battery')
  const temperature = page.locator('.omni-device .computer-temperature')

  await battery.getByText('54%', { exact: true }).waitFor()

  await temperature.getByText('47°C', { exact: true }).waitFor()

  const memoryStyle = await memory.evaluate((element) => {
    const style = getComputedStyle(element)

    return {
      border: style.borderTopWidth,
      background: style.backgroundColor,
      dot: getComputedStyle(element.querySelector('.omni-session-memory-dot')).backgroundColor,
      glass: element.classList.contains('liquid-glass'),
    }
  })

  assert.equal(memoryStyle.border, '0px')

  assert.notEqual(memoryStyle.background, 'rgba(0, 0, 0, 0)')

  assert.notEqual(memoryStyle.dot, 'rgba(0, 0, 0, 0)')

  assert.equal(memoryStyle.glass, true)

  if (process.env.CODER_TEST_SESSION_MEMORY_PNG) {
    await page.locator('.omni-header').screenshot({ path: process.env.CODER_TEST_SESSION_MEMORY_PNG })
  }

  await memory.click()

  const resources = page.getByRole('dialog', { name: '电脑资源' })

  await resources.getByText('107.0 MiB', { exact: true }).waitFor()

  await resources.getByLabel('关闭电脑资源').click()

  publish('device.resourceMonitor.changed', { enabled: false, intervalSeconds: 30 })

  await memory.waitFor({ state: 'detached' })

  await battery.waitFor({ state: 'detached' })

  await temperature.waitFor({ state: 'detached' })

  const disabledReads = { ...resourceReads }

  publish('device.battery.changed', replies['device.battery'])

  publish('device.temperature.changed', replies['device.temperature'])

  publish('transport.resumed', {})

  await delay(200)

  assert.deepEqual(resourceReads, disabledReads)

  assert.equal(await battery.count(), 0)

  assert.equal(await temperature.count(), 0)

  publish('device.resourceMonitor.changed', { enabled: true, intervalSeconds: 30 })

  await memory.waitFor()

  await battery.waitFor()

  await temperature.waitFor()

  const enabledReads = { ...resourceReads }

  publish('device.resourceMonitor.changed', { enabled: true, intervalSeconds: 1 })

  await page.waitForFunction(() => document.querySelector('.omni-session-memory')?.textContent.includes('107.0 MiB'))

  await delay(1250)

  assert.ok(resourceReads['device.memory'] > enabledReads['device.memory'])

  assert.equal(resourceReads['device.battery'], enabledReads['device.battery'])

  assert.equal(resourceReads['device.temperature'], enabledReads['device.temperature'])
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

  await memory.waitFor({ state: 'detached' })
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

  assert.match(header.background, new RegExp('[,/]\\s*0\\.58\\s*\\)$'))

  if (process.env.CODER_TEST_CHAT_SCREENSHOT) {
    await mkdir('.cache/omni-ui', { recursive: true })

    await page.screenshot({
      path: desktopHost
        ? '.cache/omni-ui/project-completed-notice-desktop.png'
        : '.cache/omni-ui/project-completed-notice.png',
    })
  }
})
