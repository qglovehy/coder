import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright-core'

const origin = process.env.CODER_H5_TEST_URL || 'http://127.0.0.1:9006'

test('全能模式右上角 GitHub 图标仅在正式版本更新时显示圆点并打开版本页', async (t) => {
  const { version } = JSON.parse(
    await readFile(new URL('../../nsis-diy-package/coder.json', import.meta.url), 'utf8'),
  )
  const currentTag = 'v' + (version.endsWith('.0') ? version.slice(0, -2) : version)
  const parts = version.split('.').map(Number)

  parts[3]++
  const newTag = 'v' + parts.join('.')
  const repository = 'https://github.com/qglovehy/coder'
  const releaseApi = 'https://api.github.com/repos/qglovehy/coder/releases/latest'
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())

  for (const { name, tag, changes, status, narrow } of [
    { name: '已有最新版', tag: currentTag },
    { name: '第四段版本号更新', tag: newTag, narrow: true },
    { name: '公开版本比已安装版本早', tag: 'v0.0.0' },
    { name: '发布草稿', tag: newTag, changes: { draft: true } },
    { name: '预览版', tag: newTag, changes: { prerelease: true } },
    { name: '接口限流后仍可打开仓库，恢复后显示新版', tag: newTag, status: 403 },
  ]) {
    await t.test(name, async (scenario) => {
      const page = await browser.newPage({
        viewport: { width: narrow ? 320 : 1392, height: 808 },
        colorScheme: 'dark',
      })

      scenario.after(() => page.close())

      const startTime = Date.now()

      if (status) {
        await page.clock.setFixedTime(startTime)
      }

      await connectFixture(page, false, 'default', false, {}, 'system')
      let responseStatus = status ?? 200

      await page.route(releaseApi, (route) =>
        route.fulfill({
          status: responseStatus,
          headers: { 'access-control-allow-origin': '*' },
          json: { tag_name: tag, draft: false, prerelease: false, ...changes },
        }),
      )

      await page.context().route(repository + '**', (route) =>
        route.fulfill({ contentType: 'text/html', body: '<title>GitHub</title>' }),
      )

      const response = page.waitForResponse(releaseApi)

      await page.goto(origin, { timeout: 90000 })

      await (await response).finished()

      const updated = tag === newTag && !changes && !status
      const github = page.getByRole('button', {
        name: updated ? `查看 CodeR 新版本 ${newTag}` : '打开 CodeR GitHub 仓库',
      })

      await github.waitFor()

      const dot = github.locator('.omni-github-update-dot')

      assert.equal(await dot.isVisible(), updated)

      assert.equal(
        await github.evaluate((button) =>
          button.nextElementSibling?.classList.contains('omni-fullscreen-button'),
        ),
        true,
      )
      const bounds = await github.boundingBox()

      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= page.viewportSize().width)

      if (updated || tag === currentTag) {
        await mkdir('.cache/omni-ui', { recursive: true })
        const actions = page.locator('.omni-header-actions')
        const mark = github.locator('.omni-github-mark')
        const iconColor = () => mark.evaluate((icon) => getComputedStyle(icon, '::before').backgroundColor)
        const darkColor = await iconColor()

        assert.notEqual(await mark.evaluate((icon) => getComputedStyle(icon, '::before').maskImage), 'none')

        if (narrow) {
          await page.setViewportSize({ width: 1392, height: 808 })
        }

        await actions.screenshot({
          path: `.cache/omni-ui/github-release-${updated ? 'new' : 'current'}-dark.png`,
        })

        await page.emulateMedia({ colorScheme: 'light' })

        await page.locator('.workspace.theme-light').waitFor()

        assert.notEqual(await iconColor(), darkColor)

        assert.equal(await dot.isVisible(), updated)

        await actions.screenshot({
          path: `.cache/omni-ui/github-release-${updated ? 'new' : 'current'}-light.png`,
        })
      }

      const popup = page.waitForEvent('popup')

      if (updated) {
        await github.press('Enter')
      } else {
        await github.click()
      }
      const tab = await popup

      await tab.waitForURL(updated ? `${repository}/releases/tag/${newTag}` : repository)

      if (status) {
        await tab.close()

        responseStatus = 200

        await page.clock.setFixedTime(startTime + 65_000)
        const retry = page.waitForResponse(releaseApi)

        await page.evaluate(() => window.dispatchEvent(new Event('focus')))

        const retried = await retry

        assert.equal(retried.status(), 200)

        assert.equal((await retried.json()).tag_name, newTag)

        await page
          .getByRole('button', { name: `查看 CodeR 新版本 ${newTag}` })
          .locator('.omni-github-update-dot')
          .waitFor({ timeout: 5000 })
      }
    })
  }
})

test('桌面端迁移旧底栏顺序，拖动后跨端口和重开窗口仍保留', async (t) => {
  const first = new URL(origin)

  first.hostname = '127.0.0.1'
  const next = new URL(first)

  next.port = first.port === '19689' ? '19690' : '19689'
  const profile = await mkdtemp(join(tmpdir(), 'coder-dock-profile-'))

  const contextOptions = {
    executablePath: process.env.CODER_TEST_CHROME,
    userAgent: 'Mozilla/5.0 CodeRDesktop/1',
    viewport: { width: 1024, height: 640 },
    reducedMotion: 'reduce',
  }
  let context

  t.after(async () => {
    await context?.close()

    await rm(profile, { recursive: true, force: true })
  })

  context = await chromium.launchPersistentContext(profile, contextOptions)
  let page = context.pages()[0]
  const buttons = () =>
    page.getByRole('group', { name: '小R全能模式功能' }).getByRole('button')
  const order = () =>
    buttons().evaluateAll((items) =>
      items.map((button) => button.getAttribute('aria-label')),
    )

  await connectFixture(page)

  await page.goto(first.href, { timeout: 90000 })

  await page.evaluate(() => {
    localStorage.setItem('coder:workspace-omni-dock-order:v1', '["history"]')
  })

  await page.reload()

  await buttons().first().waitFor()

  assert.equal((await order())[0], '历史会话')

  // 另一个端口使用相同的工作台页面，但使用独立的 localStorage。
  await page.route(next.origin + '/**', async (route) => {
    const url = new URL(route.request().url())
    const response = await route.fetch({
      url: first.origin + url.pathname + url.search,
    })

    await route.fulfill({ response })
  })

  await page.goto(next.href, { timeout: 90000 })

  await page.locator('#startup-cover').waitFor({ state: 'detached' })

  await buttons().first().waitFor()

  assert.equal((await order())[0], '历史会话')
  const start = await center(buttons().first())
  const target = await center(buttons().nth(2))

  await page.mouse.move(start.x, start.y)

  await page.mouse.down()

  await page.mouse.move(target.x, start.y, { steps: 8 })

  await page.locator('.omni-dock-dragged').waitFor({ timeout: 5000 })

  await page.mouse.up()
  const reordered = await order()

  assert.equal(reordered[2], '历史会话')

  await context.close()

  context = await chromium.launchPersistentContext(profile, contextOptions)

  page = context.pages()[0]

  await connectFixture(page)

  await page.goto(first.href, { timeout: 90000 })

  await buttons().first().waitFor()

  assert.deepEqual(await order(), reordered)
})

/** 取得按钮中心作为鼠标操作坐标。
 * @param button 底栏按钮定位器。
 */
async function center(button) {
  const box = await button.boundingBox()

  assert.ok(box)

  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** 模拟已配置的电脑连接，避免首次连接弹窗遮住底栏。
 * @param page 测试工作台所在的页面。
 * @param assistant 是否启用助手首页。
 * @param workspaceEffect 工作台特效。
 * @param withStatus 是否提供运行中的会话及小R的模型状态。
 * @param extraResponses 额外的模拟响应或返回响应的函数。
 * @param themeMode 模拟的本地主题设置。
 */
async function connectFixture(
  page,
  assistant = false,
  workspaceEffect = 'default',
  withStatus = false,
  extraResponses = {},
  themeMode = 'dark',
) {
  const actions = []
  const threads = new Map()
  let activeSocket

  await page.addInitScript(({ effect, theme }) => {
    localStorage.setItem(
      'coder:preferences:v1',
      JSON.stringify({
        agentUrl: 'ws://127.0.0.1:19438',
        agentToken: 'dock-test',
        workspaceEffect: effect,
        themeMode: theme,
      }),
    )
  }, { effect: workspaceEffect, theme: themeMode })

  await page.routeWebSocket('ws://127.0.0.1:19438/', (socket) => {
    activeSocket = socket

    socket.onMessage(async (raw) => {
      const { requestId, action, payload: request } = JSON.parse(raw)

      actions.push(action)
      const response =
        {
          'device.status': {
            cliProvider: 'codex',
            capabilities: assistant ? ['assistant'] : [],
          },
          'project.list': withStatus
            ? [
                {
                  id: 'fixture',
                  name: '测试项目',
                  path: 'D:/fixture',
                  runningThreadIds: ['running'],
                },
              ]
            : [],
          'model.list': [],
          'thread.resume': threads.has(request?.threadId)
            ? {
                thread: threads.get(request.threadId),
                activeTurnId: '',
                approvals: [],
              }
            : undefined,
          'knowledge.embeddingStatus': { status: 'ready', active: 'fixture' },
          'assistant.state': withStatus
            ? {
                turns: [],
                sessions: [],
                knowledgeSessions: [],
                model: { id: 'cli:codex:dock-model', effort: 'medium' },
                contexts: {
                  [request?.session]: {
                    usedTokens: 18,
                    contextWindow: 100,
                    updatedAt: Date.now(),
                  },
                },
              }
            : { turns: [], sessions: [] },
          'assistant.models': withStatus
            ? [
                {
                  id: 'cli:codex:dock-model',
                  label: '测试模型',
                  efforts: ['low', 'medium', 'high'],
                  defaultEffort: 'medium',
                },
              ]
            : [],
          ...extraResponses,
        }[action] ?? {}
      const payload = typeof response === 'function' ? await response(request) : response

      socket.send(
        JSON.stringify({
          version: 1,
          type: 'response',
          requestId,
          action,
          payload,
        }),
      )
    })
  })

  return {
    actions,
    threads,
    event: (action, payload) =>
      activeSocket.send(
        JSON.stringify({ version: 1, type: 'event', action, payload }),
      ),
    disconnect: () => activeSocket.close({ code: 1011 }),
  }
}

test('会话失败后留在项目进展，重试更新状态，打开后清除', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 1366, height: 786 },
    colorScheme: 'dark',
    reducedMotion: 'reduce',
  })
  const { event, threads } = await connectFixture(page, false, 'bright', true, {
    'project.list': [{ id: 'fixture', name: 'CodeR', path: 'D:/fixture' }],
  })
  const session = { projectId: 'fixture', threadId: 'failed-session' }
  const title = '检查项目改动'
  const thread = {
    id: session.threadId,
    projectId: session.projectId,
    name: title,
    updatedAt: Date.now(),
    turns: [],
  }

  threads.set(thread.id, thread)

  await page.goto(origin, { timeout: 90000 })
  const progress = page.getByRole('button', { name: '会话进展', exact: true })
  const count = progress.locator('.omni-progress-count')
  const panel = page.getByRole('region', { name: '项目进展' })
  const row = panel.getByRole('button', { name: new RegExp(title) })
  const status = row.locator('.omni-task-status')
  const redDot = progress.locator('.omni-progress-dot.is-failed')
  const rowDot = row.locator('.omni-task-failed')
  const failedLabel = status.getByText('执行失败', { exact: true })

  await page.getByRole('button', { name: '打开设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  const redTheme = settings.getByRole('button', { name: '柔和红', exact: true })

  await redTheme.click()

  await redTheme.locator('.theme-color-check').waitFor()
  const themeScreenshot = process.env.CODER_TEST_SOFT_RED_THEME_PNG

  if (themeScreenshot) {
    await page.mouse.move(1150, 720)

    await page.screenshot({ path: themeScreenshot })
  }

  await settings.getByLabel('关闭设置', { exact: true }).click()

  await settings.waitFor({ state: 'hidden' })

  const workspace = page.locator('.workspace[data-theme-color="rose"]')

  await workspace.waitFor()

  assert.equal(
    await workspace.evaluate((element) =>
      getComputedStyle(element).getPropertyValue('--control-accent').trim(),
    ),
    '#f25353',
  )

  event('thread.status', {
    ...session,
    turnId: 'first',
    running: true,
    status: 'inProgress',
  })

  event('thread.progress', {
    ...session,
    title,
    text: '正在核对测试结果。',
    updatedAt: Date.now(),
  })

  await count.getByText('1', { exact: true }).waitFor()

  await progress.click()

  await status.getByText('运行中', { exact: true }).waitFor()

  const failure = {
    ...session,
    turnId: 'first',
    running: false,
    status: 'failed',
  }

  event('thread.status', failure)

  await rowDot.waitFor({ timeout: 5000 })

  await failedLabel.waitFor()

  await count.waitFor({ state: 'detached' })

  await redDot.waitFor()

  const other = { projectId: 'fixture', threadId: 'other', turnId: 'other-turn' }

  event('thread.status', { ...other, running: true, status: 'inProgress' })

  await count.getByText('1', { exact: true }).waitFor()

  assert.equal(await progress.locator('.omni-progress-dot').count(), 0)

  assert.equal(await rowDot.isVisible(), true)

  event('thread.status', {
    ...other,
    title: '整理项目资料',
    running: false,
    status: 'completed',
  })

  await panel.getByText('已完成', { exact: true }).waitFor()

  await redDot.waitFor()
  const background = (element) => getComputedStyle(element).backgroundColor
  const failureColor = await redDot.evaluate(background)

  assert.equal(failureColor, 'rgb(228, 104, 102)')

  assert.equal(failureColor, await rowDot.evaluate(background))

  assert.notEqual(
    failureColor,
    await panel.locator('.omni-task-completed').evaluate(background),
  )

  const screenshot = process.env.CODER_TEST_FAILED_PROGRESS_PNG

  if (screenshot) {
    await page
      .getByRole('button', { name: '关闭完成提示 整理项目资料' })
      .click()

    await page.mouse.move(1000, 500)

    await redDot.waitFor()

    await page.screenshot({ path: screenshot })
  }

  event('thread.status', {
    ...session,
    turnId: 'retry',
    running: true,
    status: 'inProgress',
  })

  event('thread.progress', {
    ...session,
    title,
    text: '正在重试。',
    updatedAt: Date.now(),
  })

  event('thread.status', failure)

  await status.getByText('运行中', { exact: true }).waitFor()

  assert.equal(await row.count(), 1)

  event('thread.status', {
    ...session,
    title,
    running: false,
    status: 'systemError',
  })

  await rowDot.waitFor()

  await failedLabel.waitFor()

  await row.click()

  await row.waitFor({ state: 'detached' })

  await progress.locator('.omni-progress-dot:not(.is-failed)').waitFor()
})

test('项目进展全部完成后在数字位置显示主题圆点，逐个打开后清除', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 1240, height: 640 },
    reducedMotion: 'reduce',
  })
  const { event, threads } = await connectFixture(page, false, 'default', true)

  await page.goto(origin, { timeout: 90000 })
  const progress = page.getByRole('button', { name: '会话进展', exact: true })
  const count = progress.locator('.omni-progress-count')
  const dot = progress.locator('.omni-progress-dot')
  const tasks = page.getByRole('region', { name: '项目进展' })
  const second = { projectId: 'fixture', threadId: 'second', turnId: 'turn-2' }

  await count.filter({ hasText: new RegExp('^1$') }).waitFor()

  event('thread.status', { ...second, running: true, status: 'inProgress' })

  await count.filter({ hasText: new RegExp('^2$') }).waitFor()
  const numberCenter = await center(count)

  for (const [id, name, turnId] of [
    ['running', '第一条会话', 'turn-1'],
    ['second', '第二条会话', 'turn-2'],
  ]) {
    threads.set(id, {
      id,
      projectId: 'fixture',
      name,
      updatedAt: Date.now(),
      turns: [],
    })

    event('thread.status', {
      projectId: 'fixture',
      threadId: id,
      turnId,
      title: name,
      running: false,
      status: 'completed',
    })

    if (id === 'running') {
      await count.filter({ hasText: new RegExp('^1$') }).waitFor()

      assert.equal(await dot.count(), 0)
    }
  }

  await dot.waitFor()
  const dotCenter = await center(dot)

  assert.equal(await count.count(), 0)

  assert.ok(Math.abs(dotCenter.x - numberCenter.x) < 3)

  assert.ok(Math.abs(dotCenter.y - numberCenter.y) < 3)

  await page.setViewportSize({ width: 390, height: 760 })

  await dot.waitFor()

  for (const name of ['第二条会话', '第一条会话']) {
    await page.getByRole('button', { name: '关闭完成提示 ' + name }).click()
  }

  assert.equal(await dot.isVisible(), true)

  await progress.click()

  await tasks.waitFor()

  assert.equal(await dot.isVisible(), true)

  assert.equal(
    await dot.evaluate((element) => getComputedStyle(element).backgroundColor),
    await tasks.locator('.omni-task-completed').first().evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    ),
  )

  for (const name of ['第一条会话', '第二条会话']) {
    const task = tasks.getByRole('button', { name: new RegExp(name) })

    await task.click()

    await task.waitFor({ state: 'detached' })

    if (name === '第一条会话') {
      assert.equal(await dot.isVisible(), true)
    }
  }

  await dot.waitFor({ state: 'detached' })
})

test('普通聊天和小R共用功能清单抽屉，选中条目仅追加提示词', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())

  for (const assistant of [false, true]) {
    const page = await browser.newPage({
      viewport: { width: assistant ? 320 : 1240, height: 640 },
      reducedMotion: 'reduce',
    })
    const { actions } = await connectFixture(page, assistant)

    await page.goto(origin, { timeout: 90000 })
    const features = page.getByRole('button', { name: '功能清单', exact: true })
    const history = page.getByRole('button', { name: '历史会话', exact: true })
    const drawer = page.getByRole('region', { name: '功能清单', exact: true })
    const historyDrawer = page.getByRole('region', {
      name: '历史会话',
      exact: true,
    })
    const input = page.getByRole('textbox', { name: '任务输入' })
    const overflow = page.getByRole('button', {
      name: '收起的功能',
      exact: true,
    })
    const openFeatures = async () => {
      await overflow.click()

      await features.click()
    }

    await input.fill('已输入的草稿')

    await history.dblclick()

    await historyDrawer.waitFor()
    const historyBounds = await historyDrawer.boundingBox()

    await openFeatures()

    await drawer.waitFor()

    await historyDrawer.waitFor({ state: 'hidden' })

    assert.deepEqual(await drawer.boundingBox(), historyBounds)

    const project = drawer.getByRole('button', { name: '项目', exact: true })
    const rename = drawer.getByRole('button', {
      name: '重命名项目',
      exact: true,
    })

    await project.click()

    await rename.waitFor({ state: 'hidden' })

    await project.click()

    await rename.waitFor()

    await page.keyboard.press('Escape')

    await drawer.waitFor({ state: 'hidden' })

    await historyDrawer.waitFor()

    assert.equal(await input.inputValue(), '已输入的草稿')

    await openFeatures()

    const beforeSelection = actions.length

    if (assistant) {
      await rename.click()
    } else {
      await rename.focus()

      await page.keyboard.press('Enter')
    }

    await drawer.waitFor({ state: 'hidden' })

    await historyDrawer.waitFor()

    assert.equal(
      await input.inputValue(),
      '已输入的草稿\n\n重命名项目：【项目名称或路径】\n缺少信息请先问我。',
    )

    await input.fill('')

    await openFeatures()

    await drawer
      .getByRole('button', { name: '查看会话状态', exact: true })
      .click()

    await drawer.waitFor({ state: 'hidden' })

    assert.equal(await input.inputValue(), '查看会话状态')

    assert.deepEqual(
      actions
        .slice(beforeSelection)
        .filter((action) => action !== 'assistant.history'),
      [],
    )

    await page.close()
  }
})

test('底栏上下文短弧比六个档位点各宽 1px，过半变橙、快满变红', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 1366, height: 786 },
    deviceScaleFactor: 2,
    reducedMotion: 'reduce',
    userAgent: 'Mozilla/5.0 CodeRDesktop/1',
  })

  let usedTokens = 58
  let revision = 1
  const fixture = await connectFixture(page, true, 'default', true, {
    'assistant.models': [
      {
        id: 'cli:codex:dock-model',
        label: '测试模型',
        efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'medium',
      },
    ],
    'assistant.state': ({ session }) => ({
      revision,
      turns: [],
      sessions: [],
      model: { id: 'cli:codex:dock-model', effort: 'medium' },
      contexts: {
        [session]: {
          usedTokens,
          contextWindow: 100,
          updatedAt: Date.now(),
        },
      },
    }),
  })

  await page.goto(origin, { timeout: 90000 })
  const dock = page.getByRole('group', { name: '小R全能模式功能' })
  const sessionSettings = dock.locator('.omni-more-trigger')
  const arc = sessionSettings.locator('.context-ring--arc')
  const progress = arc.locator('path.context-progress')

  await progress.waitFor()

  await sessionSettings.locator('.omni-dock-effort-dot.is-current').waitFor()

  assert.equal(await sessionSettings.locator('.omni-dock-effort-dot').count(), 6)

  assert.equal(await arc.locator('circle').count(), 0)

  assert.equal(await arc.locator('path').count(), 2)
  const geometry = await progress.evaluate((path) => {
    const button = path.closest('.omni-more-trigger')
    const buttonBounds = button.getBoundingClientRect()
    const points = [0, path.getTotalLength()].map((position) =>
      path.getPointAtLength(position).matrixTransform(path.getScreenCTM()),
    )
    const dots = button.querySelectorAll('.omni-dock-effort-dot')
    const centerX = buttonBounds.left + buttonBounds.width / 2
    const centerY = buttonBounds.top + buttonBounds.height / 2

    return {
      fraction:
        1 -
        Number(path.getAttribute('stroke-dashoffset')) /
          Number(path.getAttribute('stroke-dasharray')),
      alignment: [dots[0], dots[dots.length - 1]].map((dot, index) => {
        const bounds = dot.getBoundingClientRect()
        const dotX = bounds.left + bounds.width / 2
        const dotY = bounds.top + bounds.height / 2

        return {
          outward: (points[index].x - dotX) * (index === 0 ? -1 : 1),
          radiusDifference:
            Math.hypot(points[index].x - centerX, points[index].y - centerY) -
            Math.hypot(dotX - centerX, dotY - centerY),
        }
      }),
    }
  })

  assert.ok(Math.abs(geometry.fraction - 0.58) < 0.001)

  for (const { outward, radiusDifference } of geometry.alignment) {
    assert.ok(Math.abs(outward - 1) < 0.5, `弧端延长了 ${outward}px`)

    assert.ok(Math.abs(radiusDifference) < 0.5)
  }

  const waitForUsageColor = async (token) => {
    const color = await sessionSettings.evaluate(
      (button, name) => getComputedStyle(button).getPropertyValue(name).trim(),
      token,
    )

    await arc.locator(`path.context-progress[stroke="${color}"]`).waitFor()
  }

  await waitForUsageColor('--quota-mid')

  if (process.env.CODER_CONTEXT_PREVIEW_PNG) {
    await dock.screenshot({ path: process.env.CODER_CONTEXT_PREVIEW_PNG })
  }

  for (const [percentage, color] of [
    [49, '--quota-full'],
    [50, '--quota-mid'],
    [85, '--quota-low'],
    [84, '--quota-mid'],
  ]) {
    usedTokens = percentage

    revision += 1

    fixture.event('assistant.changed', {})

    await waitForUsageColor(color)
  }
})

test('底栏右键收起功能，窄屏和固定规则在弹层、拖动和重开后保持一致', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())

  const page = await browser.newPage({
    viewport: { width: 1240, height: 640 },
    reducedMotion: 'reduce',
    userAgent: 'Mozilla/5.0 CodeRDesktop/1',
  })

  await connectFixture(page, true, 'glass', true)

  await page.goto(origin, { timeout: 90000 })

  const rail = page.getByRole('group', { name: '小R全能模式功能' })
  const button = (name) => rail.getByRole('button', { name, exact: true })
  const drawer = page.getByRole('region', { name: '收起的功能', exact: true })
  const overflow = button('收起的功能')
  const sessionSettings = rail.locator('.omni-more-trigger')
  const collapsedSessionSettings = drawer.getByRole('button', {
    name: '会话设置',
    exact: true,
  })
  const more = page.locator('#omni-more-panel')
  const knowledgeSwitch = more.getByRole('switch', { name: '会话知识库' })
  const settingsIcon = 'img[src$="/tool-settings.svg"]'
  const knowledgeBadge = '.omni-dock-knowledge-icon'
  const menu = page.locator('#omni-dock-context')
  const featureList = page.getByRole('region', {
    name: '功能清单',
    exact: true,
  })

  await overflow.click()

  await sessionSettings.locator('.context-progress').waitFor()

  await sessionSettings.locator('.omni-dock-effort-dot').nth(2).waitFor()

  await button('会话进展').locator('.omni-progress-count').waitFor()

  assert.equal(
    await overflow
      .locator('.omni-progress-count, .context-ring, .omni-dock-effort-dots')
      .count(),
    0,
  )

  assert.equal(await button('功能清单').count(), 0)

  const feature = drawer.getByRole('button', { name: '功能清单', exact: true })
  const restoreFeature = drawer.getByRole('button', {
    name: '恢复到底栏：功能清单',
  })

  await feature.click({ button: 'right' })

  const defaultSelection = menu.getByRole('button', { name: '固定收起' })

  await defaultSelection.waitFor()

  assert.equal(await defaultSelection.getAttribute('aria-pressed'), 'true')

  assert.equal(
    await defaultSelection.evaluate(
      (element) => getComputedStyle(element).borderTopWidth,
    ),
    '0px',
  )

  assert.ok(
    await defaultSelection.evaluate((element) =>
      element.classList.contains('workspace-selection-surface'),
    ),
  )

  await page.mouse.click(15, 15)

  await overflow.click()

  await restoreFeature.hover()

  assert.equal(
    await restoreFeature.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    ),
    'rgba(0, 0, 0, 0)',
  )

  await restoreFeature.click()

  await button('功能清单').click()

  await featureList.waitFor()

  await button('功能清单').click()

  await featureList.waitFor({ state: 'hidden' })

  assert.equal(await overflow.count(), 0)

  await button('历史会话').click({ button: 'right' })

  await menu.waitFor()

  assert.deepEqual(await menu.getByRole('button').allTextContents(), [
    '窄屏收起',
    '固定收起',
  ])

  assert.equal(
    await menu
      .locator('.workspace-surface-layer')
      .evaluate((element) => getComputedStyle(element).backdropFilter),
    'blur(16px) saturate(1.8)',
  )

  await menu.getByRole('button', { name: '窄屏收起' }).click()

  await button('历史会话').waitFor()

  assert.equal(await overflow.count(), 0)

  await page.setViewportSize({ width: 699, height: 640 })

  await button('历史会话').waitFor({ state: 'hidden' })

  await overflow.click()

  await drawer.getByRole('button', { name: '历史会话', exact: true }).click()
  const history = page.getByRole('region', { name: '历史会话', exact: true })

  await history.waitFor()

  await page.keyboard.press('Escape')

  await history.waitFor({ state: 'hidden' })

  await page.setViewportSize({ width: 700, height: 640 })

  await button('历史会话').waitFor()

  await overflow.waitFor({ state: 'hidden' })

  await sessionSettings.hover()

  assert.equal(
    await sessionSettings.locator('.omni-dock-tooltip').textContent(),
    '会话设置',
  )

  await sessionSettings.locator(settingsIcon).waitFor()

  assert.equal(await sessionSettings.locator(knowledgeBadge).count(), 0)

  await sessionSettings.click()

  await knowledgeSwitch.click()

  await page
    .locator('.app-dialog-confirm')
    .filter({ hasText: new RegExp('^启用$') })
    .click()

  await more.waitFor({ state: 'hidden' })

  const activeBadge = sessionSettings.locator(knowledgeBadge)

  await activeBadge.waitFor()

  const settingsCenter = await center(sessionSettings.locator(settingsIcon))
  const badgeCenter = await center(activeBadge)

  assert.ok(badgeCenter.x > settingsCenter.x && badgeCenter.y > settingsCenter.y)

  assert.equal(
    await activeBadge.evaluate(
      (badge) => getComputedStyle(badge).backgroundColor,
    ),
    'rgb(255, 255, 255)',
  )

  await button('打开设置').click()

  const appearance = page.locator('.settings-dialog')

  await appearance.getByRole('button', { name: '明亮', exact: true }).click()

  await activeBadge.and(page.locator('.theme-light ' + knowledgeBadge)).waitFor()

  await page.keyboard.press('Escape')

  await appearance.waitFor({ state: 'hidden' })

  assert.equal(
    await activeBadge.evaluate(
      (badge) => getComputedStyle(badge).backgroundColor,
    ),
    'rgb(0, 0, 0)',
  )

  await sessionSettings.focus()

  await page.keyboard.press('Shift+F10')

  await menu.getByRole('button', { name: '固定收起' }).click()

  await sessionSettings.waitFor({ state: 'hidden' })

  await overflow.waitFor()

  assert.equal(await overflow.locator('.context-progress').count(), 1)

  assert.equal(await overflow.locator('.omni-dock-effort-dot').count(), 3)

  assert.equal(await overflow.locator('.omni-progress-count').count(), 0)

  await button('会话进展').click({ button: 'right' })

  await menu.getByRole('button', { name: '固定收起' }).click()

  assert.equal(
    await overflow.locator('.omni-progress-count').textContent(),
    '1',
  )

  await overflow.click()

  await collapsedSessionSettings.locator(knowledgeBadge).waitFor()

  await collapsedSessionSettings.locator(settingsIcon).waitFor()

  await collapsedSessionSettings.click()

  await knowledgeSwitch.click()

  await knowledgeSwitch.and(more.locator('[aria-checked="false"]')).waitFor()

  await page.keyboard.press('Escape')

  await more.waitFor({ state: 'hidden' })

  await overflow.click()

  await collapsedSessionSettings.locator(settingsIcon).waitFor()

  assert.equal(await collapsedSessionSettings.locator(knowledgeBadge).count(), 0)

  await drawer.getByRole('button', { name: '恢复到底栏：会话进展' }).click()

  assert.equal(await overflow.locator('.omni-progress-count').count(), 0)

  await overflow.click()

  const first = await center(button('新对话'))
  const target = await center(button('工作目录'))

  await page.mouse.move(first.x, first.y)

  await page.mouse.down()

  await page.mouse.move(target.x, target.y, { steps: 6 })

  await page.locator('.omni-dock-dragged').waitFor()

  await page.mouse.up()

  assert.equal(
    await rail.getByRole('button').first().getAttribute('aria-label'),
    '工作目录',
  )

  await page.reload()

  await overflow.click()

  await collapsedSessionSettings.click()

  await more.waitFor()

  await page.keyboard.press('Escape')

  await more.waitFor({ state: 'hidden' })

  await overflow.click()

  await collapsedSessionSettings.click({ button: 'right' })
  const fixed = menu.getByRole('button', { name: '固定收起' })

  await fixed.waitFor()

  assert.equal(await fixed.getAttribute('aria-pressed'), 'true')

  await fixed.click()

  await sessionSettings.waitFor()

  await drawer.waitFor({ state: 'hidden' })

  await overflow.waitFor({ state: 'hidden' })

  await page.setViewportSize({ width: 320, height: 530 })

  await overflow.click()
  const bounds = await drawer.boundingBox()

  assert.ok(
    bounds && bounds.x >= 0 && bounds.x + bounds.width <= 320 && bounds.y >= 0,
  )

  await drawer.getByRole('button', { name: '恢复到底栏：历史会话' }).click()

  await button('历史会话').waitFor()

  await overflow.waitFor({ state: 'hidden' })

  await button('功能清单').waitFor()
})

test('小R首页触屏重开更多菜单时直接显示在底栏上方', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 390, height: 800 },
    hasTouch: true,
    reducedMotion: 'reduce',
  })

  await connectFixture(page, true)

  await page.goto(origin, { timeout: 90000 })

  await page.locator('#startup-cover').waitFor({ state: 'detached' })

  await page
    .locator('.omni-workspace .assistant .single-screen-composer')
    .waitFor()
  const trigger = page.locator('.omni-more-trigger')
  const panel = page.getByRole('region', { name: '会话设置', exact: true })

  for (let count = 0; count < 3; count++) {
    await trigger.tap()

    await panel.waitFor()

    const placement = await panel.evaluate((element) => {
      const bounds = element.getBoundingClientRect()
      const rail = document
        .querySelector('.omni-dock-rail')
        .getBoundingClientRect()

      return {
        left: bounds.left,
        right: bounds.right,
        gap: rail.top - bounds.bottom,
      }
    })

    assert.ok(placement.left >= 0 && placement.right <= 390)

    assert.ok(Math.abs(placement.gap - 8) < 2, JSON.stringify(placement))

    await trigger.tap()

    await panel.waitFor({ state: 'hidden' })
  }
})

test('刷新等待电脑响应时底栏保持在底部，禁用按钮仍有圆底', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())

  const page = await browser.newPage({
    viewport: { width: 1287, height: 718 },
    reducedMotion: 'reduce',
  })
  const statusRequested = Promise.withResolvers()
  const deviceStatus = Promise.withResolvers()
  let rejectConnection = false

  await page.routeWebSocket('ws://127.0.0.1:19438/', (socket) => {
    if (rejectConnection) {
      socket.close({ code: 1011 })

      return
    }

    socket.onMessage(async (raw) => {
      const { requestId, action } = JSON.parse(raw)

      if (action === 'device.status') {
        statusRequested.resolve()
      }
      const payload = {
        'device.status': () => deviceStatus.promise,
        'project.list': () => [],
        'model.list': () => [],
        'assistant.state': () => ({ turns: [], sessions: [] }),
        'assistant.models': () => [],
      }[action]

      socket.send(
        JSON.stringify({
          version: 1,
          type: 'response',
          requestId,
          action,
          payload: payload ? await payload() : {},
        }),
      )
    })
  })

  await page.goto(origin, { timeout: 90000 })

  const dock = page.getByRole('group', { name: '小R全能模式功能' })

  await dock.waitFor()

  await page.evaluate(() => {
    localStorage.setItem(
      'coder:preferences:v1',
      JSON.stringify({
        agentUrl: 'ws://127.0.0.1:19438',
        agentToken: 'reload-test',
        themeMode: 'system',
      }),
    )
  })

  await page.reload({ timeout: 90000 })
  const newThread = dock.getByRole('button', { name: '新对话', exact: true })
  const assistant = page.locator('.omni-workspace .assistant')

  await dock.waitFor()
  const loading = page.getByRole('status').getByText('正在加载工作区…')

  await loading.waitFor()

  await statusRequested.promise

  await page.locator('#startup-cover').waitFor({ state: 'detached' })

  const before = await dock.boundingBox()

  assert.ok(before && before.y > 600)

  assert.equal(await newThread.isDisabled(), true)

  assert.notEqual(
    await newThread.evaluate(
      (button) => getComputedStyle(button).backgroundColor,
    ),
    'rgba(0, 0, 0, 0)',
  )

  assert.equal(await page.locator('.omni-greeting').count(), 0)

  assert.equal(await assistant.count(), 0)

  assert.equal(
    await page.getByRole('textbox', { name: '任务输入' }).isVisible(),
    false,
  )

  deviceStatus.resolve({ cliProvider: 'codex', capabilities: ['assistant'] })

  await assistant.waitFor()

  await assistant.getByRole('textbox', { name: '任务输入' }).waitFor()

  assert.equal((await dock.boundingBox())?.y, before.y)

  rejectConnection = true

  await page.setViewportSize({ width: 390, height: 740 })

  await page.emulateMedia({ colorScheme: 'light' })

  await page.reload({ timeout: 90000 })

  await page.locator('.omni-greeting').waitFor()

  assert.equal(await loading.count(), 0)

  const narrow = await dock.boundingBox()

  assert.ok(narrow && narrow.y > 600 && narrow.x + narrow.width <= 390)

  assert.equal(await newThread.isDisabled(), true)

  assert.notEqual(
    await newThread.evaluate(
      (button) => getComputedStyle(button).backgroundColor,
    ),
    'rgba(0, 0, 0, 0)',
  )

  await page.getByRole('dialog', { name: '连接电脑' }).waitFor()
})

test('底栏打开知识库时保留全能模式，可以切换栏目和返回会话', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())

  const page = await browser.newPage({ viewport: { width: 390, height: 740 } })
  const dock = page.getByRole('group', { name: '小R全能模式功能' })
  const knowledge = dock.getByRole('button', { name: '知识库', exact: true })
  const input = page.getByRole('textbox', { name: '任务输入' })
  const navigation = page.getByRole('group', { name: '知识库导航' })

  const { disconnect } = await connectFixture(page)

  await page.goto(origin, { timeout: 90000 })

  await input.waitFor()

  await knowledge.click()

  await page.locator('.knowledge-title').getByText('个人知识库').waitFor()

  assert.equal(await knowledge.getAttribute('aria-pressed'), 'true')

  await input.waitFor({ state: 'hidden' })

  await navigation.getByRole('button', { name: '笔记', exact: true }).click()

  await page.locator('.knowledge-title').getByText('笔记与复盘').waitFor()

  const [pageBounds, dockBounds] = await Promise.all([
    page.locator('.knowledge-scroll').boundingBox(),
    dock.boundingBox(),
  ])

  assert.ok(pageBounds.y + pageBounds.height <= dockBounds.y)

  await page.getByRole('button', { name: '返回会话', exact: true }).click()

  await input.waitFor()

  await knowledge.click()

  await page.locator('.knowledge-title').getByText('笔记与复盘').waitFor()

  await knowledge.click()

  await input.waitFor()

  assert.ok(await dock.isVisible())

  await knowledge.click()

  await page.locator('.knowledge-title').getByText('笔记与复盘').waitFor()

  await disconnect()

  await page.getByText('连接电脑后可使用个人知识库', { exact: true }).waitFor()
})

test('知识库列表滚动、实时搜索和整行预览', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())

  const page = await browser.newPage({ viewport: { width: 1366, height: 794 } })
  const sources = Array.from({ length: 32 }, (_, index) => ({
    id: 'source-' + index,
    title: '测试资料 ' + (index + 1),
    type: 'document',
    date: '2026-12-21',
    daily: false,
    bytes: 100,
  }))
  const documents = sources.map(({ id, date }, index) => ({
    id: 'note-' + id,
    title: '测试笔记 ' + (index + 1),
    category: 'knowledge',
    section: '思维模型',
    date,
  }))

  const noteBodies = new Map()
  const { actions } = await connectFixture(page, false, 'default', false, {
    'knowledge.status': (request) => ({
      sources: sources.filter(({ title }) => title.includes(request?.query ?? '')),
      documents,
      models: [],
      librarySearchVersion: 1,
      settings: { dailyEnabled: false, dailyTime: '21:00', modelId: '' },
    }),
    'knowledge.search': async ({ query }) => {
      if (query === '旧搜索') {
        await new Promise((resolve) => setTimeout(resolve, 1000))
      }

      return {
        entries: sources
          .filter(({ title }) => title.includes(query))
          .map(({ id, title, date }) => ({ kind: 'source', id, title, date })),
        next: query === '测试资料' ? sources.length : null,
      }
    },
    'knowledge.source': ({ id }) => ({
      ...sources.find((item) => item.id === id),
      text: '资料正文\n\n' + '长资料的正文内容。\n\n'.repeat(40),
    }),
    'knowledge.document': ({ id }) => ({
      ...documents.find((item) => item.id === id),
      markdown: noteBodies.get(id) ?? '笔记正文',
    }),
    'knowledge.editNote': ({ id, markdown }) => {
      noteBodies.set(id, markdown)

      return { id }
    },
  })

  await page.goto(origin, { timeout: 90000 })

  const dock = page.getByRole('group', { name: '小R全能模式功能' })
  const navigation = page.getByRole('group', { name: '知识库导航' })
  const outerScroll = page.locator(
    '.knowledge-scroll > .uni-scroll-view > .uni-scroll-view',
  )
  const scrollArea = '.knowledge-list-scroll > .uni-scroll-view > .uni-scroll-view'

  page.setDefaultTimeout(8000)

  await dock.getByRole('button', { name: '知识库', exact: true }).click()

  /** 滚动列表，并确认页面没有跟着滚动。
   * @param list 列表实际接收滚轮事件的区域。
   */
  async function wheelList(list) {
    await list.hover()

    await page.mouse.wheel(0, 240)

    await page.waitForFunction((element) => element.scrollTop > 0, await list.elementHandle())

    assert.equal(await outerScroll.evaluate((item) => item.scrollTop), 0)
  }

  for (const viewport of [
    { width: 1366, height: 690 },
    { width: 390, height: 794 },
  ]) {
    await page.setViewportSize(viewport)

    await navigation.getByRole('button', { name: '首页', exact: true }).click()

    for (const name of ['最近资料', '最近整理']) {
      const recent = page.getByRole('region', { name })

      assert.equal(
        await recent.locator('.knowledge-overview-rows').evaluate(
          (rows) => getComputedStyle(rows).paddingInlineEnd,
        ),
        '10px',
      )

      await wheelList(recent.locator(scrollArea))
    }

    for (const [name, title] of [
      ['资料库', '测试资料'],
      ['笔记', '测试笔记'],
    ]) {
      await navigation.getByRole('button', { name, exact: true }).click()
      const pagination = page.getByRole('navigation', { name: '分页' })
      const next = pagination.getByLabel('下一页')

      await next.waitFor()
      const list = page.locator(scrollArea)
      const [before, listBounds, dockBounds] = await Promise.all([
        pagination.boundingBox(),
        list.boundingBox(),
        dock.boundingBox(),
      ])

      assert.ok(listBounds.height > 0)

      assert.ok(listBounds.y + listBounds.height <= before.y)

      assert.ok(before.y + before.height <= dockBounds.y)

      await wheelList(list)

      assert.deepEqual(await pagination.boundingBox(), before)

      await next.click()

      await list.getByText(title + ' 16', { exact: true }).waitFor()

      assert.equal(await list.evaluate((item) => item.scrollTop), 0)

      assert.deepEqual(await pagination.boundingBox(), before)

      await pagination.getByLabel('上一页').click()

      await list.getByText(title + ' 1', { exact: true }).waitFor()
    }
  }

  const noteQuery = page.getByRole('textbox', { name: '搜索笔记标题' })

  await noteQuery.fill('测试笔记 32')

  await page.locator('.knowledge-note-list').getByText('测试笔记 32', { exact: true }).waitFor()

  assert.equal(await page.getByText('测试笔记 1', { exact: true }).count(), 0)

  await page.locator('.knowledge-note-list .knowledge-preview-row .knowledge-muted').click()
  const preview = page.locator('.knowledge-preview [role="dialog"]')

  /** 检查弹窗边缘与当前窗口对齐。
   * @param dialog 已打开的知识库弹窗。
   */
  async function verifyFullscreen(dialog) {
    const bounds = await dialog.evaluate((element) => ({
      x: element.offsetLeft,
      y: element.offsetTop,
      width: element.offsetWidth,
      height: element.offsetHeight,
    }))

    assert.deepEqual(bounds, { x: 0, y: 0, ...page.viewportSize() })
  }

  await preview.getByText('笔记正文').waitFor()

  await verifyFullscreen(preview)

  const editor = preview.locator('.tiptap')

  await editor.fill('已保存的笔记正文')

  await page.setViewportSize({ width: 390, height: 460 })

  await verifyFullscreen(preview)

  await preview.getByText('保存并关闭', { exact: true }).click()

  await preview.waitFor({ state: 'hidden' })

  assert.match(noteBodies.get('note-source-31'), new RegExp('已保存的笔记正文'))

  await page.setViewportSize({ width: 390, height: 794 })

  await page.getByLabel('清空笔记搜索').click()

  await page.getByRole('button', { name: '年终总结', exact: true }).click()

  await page.getByText('暂无条目', { exact: true }).waitFor()

  assert.equal(await page.getByRole('navigation', { name: '分页' }).count(), 0)

  await navigation.getByRole('button', { name: '资料库', exact: true }).click()
  const sourceQuery = page.getByRole('textbox', { name: '搜索资料', exact: true })

  await sourceQuery.fill('测试资料 32')
  const sourceRow = page.locator('.knowledge-source-row').filter({ hasText: '测试资料 32' })

  const rowBackground = await sourceRow.evaluate((row) => getComputedStyle(row).backgroundColor)

  await sourceRow.hover()

  assert.equal(await sourceRow.evaluate((row) => getComputedStyle(row).backgroundColor), rowBackground)

  await page.setViewportSize({ width: 636, height: 775 })

  await sourceRow.locator('.knowledge-muted').click()

  await preview.getByText('资料正文', { exact: true }).waitFor()

  await verifyFullscreen(preview)

  const reading = preview.locator('.app-form-dialog-body')

  await reading.hover()

  await page.mouse.wheel(0, 280)

  await page.waitForFunction(
    (body) => body.scrollTop > 0,
    await reading.elementHandle(),
  )

  await preview.getByText('编辑资料', { exact: true }).click()

  await preview.getByLabel('资料标题', { exact: true }).waitFor()

  await verifyFullscreen(preview)

  await page.setViewportSize({ width: 1366, height: 775 })

  assert.ok(
    await preview.evaluate(
      (element) => element.offsetTop > 0 && element.offsetWidth < window.innerWidth,
    ),
  )

  await page.setViewportSize({ width: 636, height: 775 })

  await verifyFullscreen(preview)

  await preview.getByText('取消编辑', { exact: true }).click()

  await preview.getByLabel(new RegExp('^关闭')).click()

  await sourceRow.getByLabel('删除资料：测试资料 32').click()
  const deletion = page.getByRole('dialog', { name: '删除资料' })

  await deletion.waitFor()

  assert.equal(actions.filter((action) => action === 'knowledge.source').length, 1)

  await deletion.getByText('取消', { exact: true }).click()

  await page.getByRole('button', { name: '新建资料', exact: true }).click()
  const create = page.getByRole('dialog', { name: '新建资料' })

  await create.getByLabel('资料标题', { exact: true }).waitFor()

  await verifyFullscreen(create)

  await create.getByLabel('关闭新建资料', { exact: true }).click()

  await sourceQuery.fill('')

  await page.getByRole('navigation', { name: '分页' }).waitFor()

  await navigation.getByRole('button', { name: '首页', exact: true }).click()
  const homeQuery = page.getByRole('textbox', { name: '搜索个人知识库资料' })

  await homeQuery.fill('旧搜索')

  await page.getByText('正在搜索…', { exact: true }).waitFor()

  await homeQuery.fill('测试资料')

  const more = page.getByText('更多结果', { exact: true })

  await more.waitFor()
  const before = await more.boundingBox()
  const dockBounds = await dock.boundingBox()

  assert.ok(before.y + before.height <= dockBounds.y)

  await wheelList(page.locator(scrollArea))

  assert.deepEqual(await more.boundingBox(), before)

  await homeQuery.fill('')

  await page.setViewportSize({ width: 713, height: 775 })

  for (const name of ['最近资料', '最近整理']) {
    const recent = page.getByRole('region', { name })

    await recent.locator('.knowledge-preview-row').first().click()

    await preview.waitFor()

    await verifyFullscreen(preview)

    await preview.getByLabel(new RegExp('^关闭')).click()
  }
})

test('运行中从工作目录进入同一项目或其他项目的新会话，原任务继续运行', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 1366, height: 786 },
    reducedMotion: 'reduce',
  })

  page.setDefaultTimeout(20000)
  const current = { id: 'fixture', name: '当前项目', path: 'D:/fixture', runningThreadIds: ['running'] }
  const others = Array.from({ length: 15 }, (_, index) => ({
    id: 'project-' + index,
    name: '项目 ' + index,
    path: 'D:/project-' + index,
  }))
  const target = others.at(-1)
  const { actions } = await connectFixture(page, false, 'glass', true, {
    'project.list': [current, ...others],
    'thread.resume': {
      thread: {
        id: 'running',
        projectId: current.id,
        name: '运行中的原会话',
        running: true,
        turns: [{ id: 'turn', status: 'inProgress', items: [] }],
      },
      activeTurnId: 'turn',
      approvals: [],
    },
  })

  await page.goto(origin, { timeout: 90000 })

  const progress = page.getByRole('button', { name: '会话进展', exact: true })
  const heading = page.locator('.omni-thread-heading')
  const directory = page.getByRole('button', { name: '查看工作目录' })
  const menu = page.locator('.omni-directory-menu')
  const projects = menu.locator('.omni-directory-list')
  const composer = page.locator('.single-screen-composer textarea:visible')

  for (const project of [current, target]) {
    await progress.click()

    await page.locator('.omni-task').first().click()

    await heading.getByText('运行中的原会话').waitFor()

    if (project === current) {
      await composer.fill('保留原会话草稿')
    } else {
      assert.equal(await composer.inputValue(), '保留原会话草稿')

      await page.setViewportSize({ width: 390, height: 760 })
    }

    await directory.click()

    await menu.locator('.omni-directory-current').getByText(current.path).waitFor()

    assert.equal(await projects.getByRole('button').count(), others.length + 2)

    assert.equal(await projects.evaluate((list) => list.previousElementSibling.classList.contains('omni-directory-current') && list.nextElementSibling.classList.contains('omni-directory-chat')), true)

    await projects.getByRole('button', { name: project.name, exact: true }).click()

    await menu.waitFor({ state: 'hidden' })

    await heading.waitFor({ state: 'hidden' })

    await directory.getByText(project.name, { exact: true }).waitFor()

    assert.equal(await composer.inputValue(), '')
  }

  assert.equal(actions.includes('turn.interrupt'), false)

  assert.equal(actions.includes('thread.start'), false)

  await progress.click()

  await page.locator('.omni-task').first().click()

  await heading.getByText('运行中的原会话').waitFor()

  assert.equal(await composer.inputValue(), '保留原会话草稿')
})

test('全能模式附件旁的加号复用电脑目录选择，取消保留会话，确认添加项目', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 1366, height: 786 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) CodeRDesktop/1',
  })

  page.setDefaultTimeout(20000)
  const selection = Promise.withResolvers()
  const project = { id: 'added-project', name: '新项目', path: 'D:/added-project' }
  const added = []
  let directoryRequests = 0

  await connectFixture(page, false, 'glass', true, {
    'thread.resume': {
      thread: {
        id: 'running',
        projectId: 'fixture',
        name: '原项目会话',
        running: true,
        turns: [{ id: 'turn', status: 'inProgress', items: [] }],
      },
      activeTurnId: 'turn',
      approvals: [],
    },
    'directory.select': () => {
      directoryRequests++

      return directoryRequests === 1 ? selection.promise : project
    },
    'project.add': (request) => {
      added.push(request)

      return project
    },
  })

  await page.goto(origin, { timeout: 90000 })

  await page.getByRole('button', { name: '会话进展', exact: true }).click()

  await page.locator('.omni-task').first().click()

  const heading = page.locator('.omni-thread-heading')
  const controls = page.locator('.omni-directory-controls:visible')
  const add = controls.locator('.omni-add-project-link')

  await heading.getByText('原项目会话').waitFor()

  assert.equal(await add.getAttribute('aria-label'), '添加项目')

  assert.equal(
    await add.evaluate((button) => button.nextElementSibling?.getAttribute('aria-label')),
    '附件',
  )

  await add.click()

  try {
    await add.locator('.loading-orbit').waitFor()

    assert.equal(await add.getAttribute('aria-disabled'), 'true')
  } finally {
    selection.resolve(null)
  }

  await add.locator('.loading-orbit').waitFor({ state: 'detached' })

  await heading.getByText('原项目会话').waitFor()

  assert.equal(added.length, 0)

  await add.click()

  await controls.getByRole('button', { name: '查看工作目录' }).getByText(project.name).waitFor()

  assert.deepEqual(added, [{ name: project.name, path: project.path }])

  assert.equal(directoryRequests, 2)
})

test('从小R首页添加目录后，直接进入新项目并在该目录发送消息', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 1366, height: 786 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) CodeRDesktop/1',
  })

  const project = {
    id: 'added-project',
    name: '新项目',
    path: 'D:/added-project',
  }
  const chat = { id: 'general-chat', name: '聊天', path: 'D:/chats' }
  const saved = new Map()
  const started = []
  const sent = Promise.withResolvers()

  await connectFixture(page, true, 'default', true, {
    'project.list': () => [...saved.values()],
    'project.chat': chat,
    'model.list': [{ id: 'fixture-model', name: '测试模型' }],
    'directory.select': { name: project.name, path: project.path },
    'project.add': (request) => {
      assert.deepEqual(request, { name: project.name, path: project.path })

      saved.set(project.id, project)

      return project
    },
    'thread.start': ({ projectId }) => {
      started.push(projectId)

      return { id: 'new-chat', projectId, name: '新项目会话', turns: [] }
    },
    'turn.start': ({ projectId, threadId, text }) => {
      sent.resolve({ projectId, threadId, text })

      return { id: 'new-turn', status: 'inProgress', items: [] }
    },
  })

  await page.goto(origin, { timeout: 90000 })

  const controls = page.locator('.omni-directory-controls:visible')
  const add = controls.getByRole('button', { name: '添加项目' })
  const directory = controls.getByRole('button', { name: '查看工作目录' })
  const greeting = page.locator('.omni-greeting-title')
  const chatButton = page.locator('.omni-directory-menu .omni-directory-chat')
  const composer = page.locator('.single-screen-composer:visible')
  const input = composer.locator('textarea')

  await greeting.filter({ hasText: '你好，我是' }).waitFor()

  await add.click()

  await greeting
    .filter({ hasText: new RegExp('^新项目$') })
    .waitFor({ timeout: 5000 })

  assert.equal(await directory.getAttribute('title'), project.path)

  assert.deepEqual([...saved.values()], [project])

  assert.deepEqual(started, [])

  await input.fill('在新目录开始工作')

  await directory.click()

  await chatButton.click()

  await directory.getByText(chat.name, { exact: true }).waitFor()

  await input.fill('独立聊天草稿')

  await add.click()

  await directory.getByText(project.name, { exact: true }).waitFor()

  assert.equal(await input.inputValue(), '在新目录开始工作')

  await directory.click()

  await chatButton.click()

  await directory.getByText(chat.name, { exact: true }).waitFor()

  assert.equal(await input.inputValue(), '独立聊天草稿')

  await add.click()

  await directory.getByText(project.name, { exact: true }).waitFor()

  await composer.locator('.submit-button').click()

  await page.locator('.omni-thread-heading').getByText('新项目会话').waitFor()

  await page.getByText('在新目录开始工作', { exact: true }).waitFor()

  assert.deepEqual(started, [project.id])

  assert.deepEqual(await sent.promise, {
    projectId: project.id,
    threadId: 'new-chat',
    text: '在新目录开始工作',
  })
})

test('混排代码块跟随四档特效，切回默认恢复原样', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 1366, height: 786 },
    reducedMotion: 'reduce',
  })
  const source = 'feat: 优化模型接入'
  const blocks = [
    { type: 'code', language: 'text', text: source },
    { type: 'metric', value: 2, label: '测试项目', unit: null },
  ]
  const mixed = blocks
    .map((block) =>
      ['```coder-mixed-v1', JSON.stringify(block), '```'].join('\n'),
    )
    .join('\n\n')

  await connectFixture(page, false, 'default', true, {
    'thread.resume': {
      thread: {
        id: 'running',
        projectId: 'fixture',
        name: '混排特效测试',
        turns: [
          {
            id: 'done',
            status: 'completed',
            items: [
              { id: 'mixed', type: 'agentMessage', text: mixed },
              {
                id: 'plain',
                type: 'agentMessage',
                text: '```text\n普通代码\n```',
              },
            ],
          },
        ],
      },
      activeTurnId: '',
      approvals: [],
    },
  })

  await page.goto(origin, { timeout: 90000 })

  await page.getByRole('button', { name: '会话进展', exact: true }).click()

  await page.locator('.omni-task').first().click()

  const code = page.locator('.mixed-answer .answer-code')
  const metric = page.locator('.mixed-answer .answer-metric')
  const plain = page
    .locator('.agent-message pre')
    .filter({ hasText: '普通代码' })
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  const effects = settings.getByRole('group', { name: '特效效果' })
  const openSettings = page.getByRole('button', {
    name: '打开设置',
    exact: true,
  })
  const surface = () =>
    code.evaluate((element) => {
      const card = getComputedStyle(element)
      const pre = getComputedStyle(element.querySelector('pre'))

      return {
        filter: card.backdropFilter,
        texture: card.backgroundImage,
        codeBackground: pre.backgroundColor,
        codeBorder: pre.borderTopWidth,
      }
    })

  await code.getByText(source, { exact: true }).waitFor()

  await metric.getByText('测试项目', { exact: true }).waitFor()

  const baseline = await surface()
  const plainSurface = () =>
    plain.evaluate((element) => {
      const style = getComputedStyle(element)

      return { background: style.backgroundColor, border: style.borderTopWidth }
    })
  const plainBaseline = await plainSurface()

  assert.equal(baseline.filter, 'none')

  assert.equal(baseline.codeBorder, '0px')

  assert.equal(plainBaseline.border, '1px')

  assert.notEqual(baseline.codeBackground, 'rgba(0, 0, 0, 0)')

  await code.screenshot({ path: join(tmpdir(), 'coder-mixed-default.png') })

  let glassTexture
  let glassMetricTexture

  for (const [name, filter] of [
    ['柔光磨砂', 'blur(8px) saturate(1.5)'],
    ['玻璃质感', 'blur(16px) saturate(1.8)'],
    ['晶莹玻璃', 'blur(16px) saturate(1.8)'],
    ['默认', 'none'],
  ]) {
    await openSettings.click()

    await effects.getByRole('button', { name, exact: true }).click()

    await page.keyboard.press('Escape')

    await settings.waitFor({ state: 'hidden' })

    await page.waitForFunction((value) => {
      const card = document.querySelector('.mixed-answer .answer-code')

      return card && getComputedStyle(card).backdropFilter === value
    }, filter)

    const state = await surface()

    assert.equal(state.filter, filter, name)
    const metricStyle = await metric.evaluate((element) => {
      const style = getComputedStyle(element)

      return { filter: style.backdropFilter, texture: style.backgroundImage }
    })

    assert.equal(metricStyle.filter, filter, name)

    assert.deepEqual(await plainSurface(), plainBaseline)

    assert.equal(state.codeBorder, '0px', name)

    assert.equal((await code.locator('pre code').innerText()).trimEnd(), source)

    if (name === '默认') {
      assert.deepEqual(state, baseline)
    } else {
      assert.equal(state.codeBackground, 'rgba(0, 0, 0, 0)')
    }

    if (name === '玻璃质感') {
      glassTexture = state.texture

      glassMetricTexture = metricStyle.texture
    } else if (name === '晶莹玻璃') {
      assert.notEqual(state.texture, glassTexture)

      assert.notEqual(metricStyle.texture, glassMetricTexture)

      await code.screenshot({ path: join(tmpdir(), 'coder-mixed-crystal.png') })
    }
  }
})

test('会话询问切换特效时更新卡片和按钮，文字输入保持透明并能提交', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 1366, height: 786 },
    reducedMotion: 'reduce',
  })

  page.setDefaultTimeout(20000)
  const threadId = 'running'
  const projectId = 'fixture'
  const turnId = 'asking'
  const question = {
    id: 'question',
    threadId,
    turnId,
    itemId: 'question-item',
    questions: [{
      id: 'q',
      question: '希望怎样输出？',
      options: [{ label: '简短回复' }, { label: '详细说明' }],
    }],
  }
  const answers = []

  await connectFixture(page, false, 'default', true, {
    'thread.resume': {
      thread: {
        id: threadId,
        projectId,
        name: '询问测试',
        running: true,
        turns: [{ id: turnId, status: 'inProgress', items: [] }],
      },
      activeTurnId: turnId,
      approvals: [],
      questions: [question],
    },
    'input.response': (request) => {
      answers.push(request)

      return {}
    },
  })

  await page.goto(origin, { timeout: 90000 })

  await page.getByRole('button', { name: '会话进展', exact: true }).click()

  await page.locator('.omni-task').first().click()

  const card = page.getByLabel('会话内回答问题')
  const input = card.locator('.question-input input')
  const send = card.getByText('发送', { exact: true })
  const openSettings = page.getByRole('button', { name: '打开设置', exact: true })
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  const effects = settings.getByRole('group', { name: '特效效果' })

  await input.fill('保留这条自定义回答')

  const surfaces = () => card.evaluate((element) => {
    const style = (selector) => getComputedStyle(element.querySelector(selector))
    const controls = ['.question-option', '.skip-button', '.answer-button']

    return {
      border: getComputedStyle(element).borderTopWidth,
      layer: style('.workspace-surface-layer').display,
      filter: style('.workspace-surface-layer').backdropFilter,
      buttons: controls.map((selector) => style(selector).backdropFilter),
      sendBackground: style('.answer-button').backgroundImage,
      inputBackgrounds: ['.question-input', '.question-input input'].map(
        (selector) => style(selector).backgroundColor,
      ),
    }
  })
  const plain = await surfaces()

  assert.equal(plain.layer, 'none')

  assert.deepEqual(plain.buttons, ['none', 'none', 'none'])

  let glassImage

  for (const [name, filter] of [
    ['柔光磨砂', 'blur(8px) saturate(1.5)'],
    ['玻璃质感', 'blur(16px) saturate(1.8)'],
    ['晶莹玻璃', 'blur(16px) saturate(1.8)'],
  ]) {
    await openSettings.click()

    await effects.getByRole('button', { name, exact: true }).click()

    await effects.getByRole('button', { name, exact: true, pressed: true }).waitFor()

    await page.keyboard.press('Escape')

    await settings.waitFor({ state: 'hidden' })

    await page.waitForFunction(
      (value) => {
        const layer = document.querySelector('.input-card .workspace-surface-layer')

        return layer && getComputedStyle(layer).backdropFilter === value
      },
      filter,
    )

    const result = await surfaces()

    assert.equal(result.filter, filter, name)

    assert.deepEqual(result.buttons, [filter, filter, filter], name)

    assert.equal(result.border, '0px', name)

    assert.deepEqual(result.inputBackgrounds, ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'], name)

    assert.equal(await input.inputValue(), '保留这条自定义回答')

    if (name === '玻璃质感') {
      glassImage = result.sendBackground
    } else if (name === '晶莹玻璃') {
      assert.notEqual(result.sendBackground, glassImage)
    }
  }

  await page.setViewportSize({ width: 390, height: 760 })
  const [cardBox, inputBox, sendBox] = await Promise.all([
    card.boundingBox(),
    input.boundingBox(),
    send.boundingBox(),
  ])

  assert.ok(cardBox && inputBox && sendBox)

  assert.ok(inputBox.width > 80 && inputBox.x + inputBox.width <= sendBox.x)

  assert.ok(sendBox.x + sendBox.width <= cardBox.x + cardBox.width)

  await send.click()

  await card.waitFor({ state: 'detached' })

  assert.deepEqual(answers.map(({ answers }) => answers), [
    { q: { answers: ['保留这条自定义回答'] } },
  ])
})

for (const assistant of [false, true]) {
  test(`${assistant ? '小R首页' : '项目首页'}没有接入时关闭登录仍保留提示，发送统一打开模型与接入`, async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.CODER_TEST_CHROME,
    })

    t.after(() => browser.close())
    const page = await browser.newPage({
      viewport: { width: 1366, height: 786 },
    })

    page.setDefaultTimeout(20000)
    const authentication = {
      codex: 'required',
      codex2: 'required',
      codex3: 'required',
    }
    let authenticated = false
    const project = {
      id: 'assistant-workspace',
      name: '小R工作目录',
      path: 'D:/fixture',
    }
    const sent = []
    const { actions } = await connectFixture(
      page,
      assistant,
      'default',
      false,
      {
        'device.status': {
          cliProvider: 'codex',
          cliProviders: ['codex', 'codex2', 'codex3'],
          capabilities: [
            'auth.status',
            'device.cliActivity',
            'api.connections',
            ...(assistant ? ['assistant'] : []),
          ],
        },
        'auth.status': () => ({
          state: authenticated ? 'authenticated' : 'required',
          loginTarget: 'browser',
        }),
        'model.list': [{ id: 'fixture-model', name: '测试模型' }],
        'assistant.models': () =>
          authenticated
            ? [{ id: 'cli:codex:fixture-model', label: '测试模型' }]
            : [],
        'project.list': [project],
        'project.chat': project,
        'thread.start': {
          id: 'login-chat',
          projectId: project.id,
          name: '登录后发送',
          turns: [],
        },
        'turn.start': ({ text }) => {
          sent.push(text)

          return { id: 'login-turn', status: 'inProgress', items: [] }
        },
        'assistant.apply': ({ text }) => {
          sent.push(text)

          return { revision: 1, turns: [], sessions: [] }
        },
        'device.cliActivity': { running: [], authentication },
        'api.connections': { revision: 1, connections: [] },
      },
    )

    await page.goto(origin, { timeout: 90000 })

    const initialMenu = page.getByRole('region', {
      name: '模型与接入',
      exact: true,
    })

    await initialMenu.waitFor()

    await initialMenu
      .getByText('登录账号或选择已有模型，也可添加 API / 本地模型。')
      .waitFor()

    await initialMenu.getByText('API 接入管理', { exact: true }).waitFor()

    await initialMenu.getByText('本地模型管理', { exact: true }).waitFor()

    assert.equal(actions.includes('auth.login'), false)

    await initialMenu.getByRole('menuitemradio').first().click()

    await page.locator('.cli-login:visible').waitFor()

    await page
      .getByRole('button', { name: '关闭登录面板', exact: true })
      .click()
    const input = page.locator('.single-screen-composer textarea:visible')
    const button = page.locator(
      '.single-screen-composer .submit-button:visible',
    )
    const access = page.getByRole('button', {
      name: '查看登录状态',
      exact: true,
    })
    const menu = page.getByRole('region', { name: '模型与接入', exact: true })

    await access.waitFor()

    await page.screenshot({
      path: join(tmpdir(), 'coder-access-' + assistant + '.png'),
    })

    await access.click()

    await menu.waitFor()

    assert.equal(await menu.getByText('需登录', { exact: true }).count(), 3)

    await page.keyboard.press('Escape')

    await menu.waitFor({ state: 'hidden' })

    await button.click()

    await menu.waitFor()

    await input.fill('登录以后再发送这条消息')

    await input.press('Enter')

    await menu.waitFor()

    assert.equal(await input.inputValue(), '登录以后再发送这条消息')

    await page.keyboard.press('Escape')

    await input.press('Control+Enter')

    await menu.waitFor()

    await page.keyboard.press('Escape')

    await button.click()

    await menu.waitFor()

    await menu.getByRole('menuitemradio').first().click()

    await page.locator('.cli-login:visible').waitFor()

    assert.equal(actions.includes('auth.login'), false)

    await page
      .getByRole('button', { name: '关闭登录面板', exact: true })
      .click()

    await access.waitFor()

    await page.setViewportSize({ width: 390, height: 760 })

    await button.click()

    await menu.waitFor()
    const bounds = await menu.boundingBox()

    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 391)

    assert.equal(
      actions.some((action) =>
        [
          'turn.start',
          'thread.start',
          'assistant.apply',
          'attachment.upload',
        ].includes(action),
      ),
      false,
    )

    await page.screenshot({
      path: join(tmpdir(), 'coder-access-narrow-' + assistant + '.png'),
    })

    authenticated = true

    authentication.codex = 'authenticated'

    await menu.getByRole('menuitemradio').first().click()

    await access.waitFor({ state: 'hidden' })

    await button
      .and(page.getByRole('button', { name: '发送任务', exact: true }))
      .waitFor()

    assert.equal(await input.inputValue(), '登录以后再发送这条消息')

    await button.click()

    await page.waitForFunction(
      () =>
        document.querySelector('.single-screen-composer textarea')?.value ===
        '',
    )

    assert.deepEqual(sent, ['登录以后再发送这条消息'])
  })
}

test('所选账号退出后保留本地模型，发送引导明确切换，确认后沿用原稿发送', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1366, height: 786 } })
  const provider = 'api-0123456789abcdef0123456789abcdef'
  const local = { id: provider + ':ready', label: '本地测试模型' }
  const state = {
    revision: 1,
    model: { id: 'cli:codex:old', effort: '' },
    turns: [],
    sessions: [],
  }
  const operations = []
  const { actions } = await connectFixture(page, true, 'default', false, {
    'device.status': {
      cliProvider: 'codex',
      cliProviders: ['codex', 'codex2', 'codex3', provider],
      capabilities: ['auth.status', 'assistant', 'api.connections'],
    },
    'api.connections': {
      revision: 1,
      connections: [
        {
          id: provider,
          name: '本地测试模型',
          kind: 'local',
          model: 'ready',
          type: 'codex',
        },
      ],
    },
    'auth.status': { state: 'required', loginTarget: 'browser' },
    'assistant.models': [local],
    'assistant.state': () => structuredClone(state),
    'assistant.apply': (input) => {
      operations.push(input)

      if (input.kind === 'model') {
        state.model = input.model
      }

      state.revision++

      return structuredClone(state)
    },
  })

  await page.goto(origin, { timeout: 90000 })
  const menu = page.getByRole('region', { name: '模型与接入', exact: true })
  const input = page.locator('.single-screen-composer textarea:visible')
  const button = page.locator('.single-screen-composer .submit-button:visible')

  await menu.waitFor()

  await page.keyboard.press('Escape')

  await input.fill('切到本地模型后再发送')

  await button.click()

  await menu.waitFor()

  assert.equal(operations.length, 0)

  await page
    .locator('.composer-access-notice:visible')
    .getByText('当前模型已不可用，请重新登录或选择其他模型')
    .waitFor()

  await menu
    .getByRole('menuitemradio', { name: '本地测试模型', exact: true })
    .click()

  await button
    .and(page.getByRole('button', { name: '发送任务', exact: true }))
    .waitFor()

  assert.equal(await input.inputValue(), '切到本地模型后再发送')

  assert.equal(operations.length, 1)

  assert.equal(operations[0].kind, 'model')

  assert.equal(operations[0].model.id, local.id)

  assert.equal(actions.includes('device.switchCli'), false)

  await button.click()

  await page.waitForFunction(
    () =>
      document.querySelector('.single-screen-composer textarea')?.value === '',
  )

  assert.equal(operations[1].kind, 'send')

  assert.equal(operations[1].text, '切到本地模型后再发送')
})

test('小R已有可用模型时不强制登录默认 Codex，也不显示未接入提示', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1366, height: 786 } })
  const { actions } = await connectFixture(page, true, 'default', false, {
    'device.status': {
      cliProvider: 'codex',
      cliProviders: ['codex', 'codex2', 'codex3'],
      capabilities: ['auth.status', 'assistant'],
    },
    'auth.status': { state: 'required', loginTarget: 'browser' },
    'assistant.models': [
      {
        id: 'api-0123456789abcdef0123456789abcdef:ready',
        label: '可用 API 模型',
      },
    ],
  })

  await page.goto(origin, { timeout: 90000 })

  await page
    .locator('.single-screen-composer textarea:visible')
    .fill('使用已有接入')

  await page.getByRole('button', { name: '发送任务', exact: true }).waitFor()

  assert.equal(await page.locator('.cli-login:visible').count(), 0)

  assert.equal(await page.locator('.composer-access-notice').count(), 0)

  assert.equal(
    await page.getByRole('region', { name: '模型与接入', exact: true }).count(),
    0,
  )

  assert.equal(actions.includes('auth.login'), false)
})

test('模型与接入的 CLI 状态左对齐，下载失败可重试，代理确认接入后可登录', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1366, height: 786 } })

  page.setDefaultTimeout(15000)
  const tool = (provider, overrides = {}) => ({
    provider,
    installed: false,
    installable: false,
    current: '',
    latest: '',
    available: false,
    updating: false,
    restartRequired: false,
    error: '',
    accessSupported: true,
    ...overrides,
  })
  let grok = tool('grok')
  let installs = 0
  let provider = 'codex'
  const api = 'api-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const local = 'api-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  const providers = ['codex', 'codex2', 'codex3', api, local]
  const statuses = () => [
    grok,
    tool('claude', { installed: true, accessSupported: false }),
    tool('deepseek', { installed: true, accessSupported: undefined }),
    tool('gemini', { installed: true, restartRequired: true }),
  ]
  const status = () => ({
    cliProvider: provider,
    cliProviders: providers,
    capabilities: [
      'auth.status',
      'assistant',
      'api.connections',
      'device.switchCli',
      'device.cliActivity',
    ],
  })
  const { actions, event } = await connectFixture(
    page,
    true,
    'default',
    false,
    {
      'device.status': status,
      'device.switchCli': ({ cliProvider }) => {
        assert.ok(providers.includes(cliProvider))

        provider = cliProvider

        return status()
      },
      'auth.status': { state: 'required', loginTarget: 'browser' },
      'device.cliActivity': () => ({
        running: [],
        authentication: { codex: 'required', grok: 'required' },
      }),
      'api.connections': {
        revision: 1,
        connections: [
          { id: api, name: '远程 Qwen', type: 'codex', model: 'qwen' },
          {
            id: local,
            name: '本地 Qwen',
            type: 'codex',
            kind: 'local',
            model: 'qwen',
          },
        ],
      },
      'cli.updateStatus': statuses,
      'cli.checkUpdates': ({ provider: target } = {}) => {
        if (target === 'grok') {
          grok = tool('grok', { installable: true, latest: '1.2.3' })
        }

        return statuses()
      },
      'cli.update': ({ provider: target }) => {
        assert.equal(target, 'grok')

        installs++

        grok = { ...grok, updating: true, progress: 35, error: '' }

        return statuses()
      },
    },
  )

  await page.goto(origin, { timeout: 90000 })
  const menu = page.getByRole('region', { name: '模型与接入', exact: true })
  const download = menu.getByRole('menuitem', {
    name: '下载 Grok',
    exact: true,
  })
  const installed = menu.getByText('此代理未启用', { exact: true })

  await installed.waitFor()

  await menu.getByText('代理未提供此接入', { exact: true }).waitFor()

  await menu
    .getByRole('group', { name: 'API 接入', exact: true })
    .getByText('远程 Qwen')
    .waitFor()

  await menu
    .getByRole('group', { name: '本地模型', exact: true })
    .getByText('本地 Qwen')
    .waitFor()

  assert.equal(
    await menu
      .getByRole('menuitemradio', { name: new RegExp('Claude|Deep') })
      .count(),
    0,
  )

  assert.equal(actions.includes('device.switchCli'), false)

  const names = await menu
    .locator('.cli-name')
    .evaluateAll((elements) =>
      elements.map((element) => element.getBoundingClientRect().left),
    )

  assert.ok(names.length >= 6)

  assert.ok(Math.max(...names) - Math.min(...names) <= 1)
  const layout = await menu.locator('.cli-options').evaluate((list) => ({
    menuRight: list.closest('.omni-model-menu').getBoundingClientRect().right,
    listRight: list.getBoundingClientRect().right,
    rowRight: list.querySelector('.cli-row').getBoundingClientRect().right,
    scrolls: list.scrollHeight > list.clientHeight,
    gap: parseFloat(getComputedStyle(list).rowGap),
  }))

  assert.ok(layout.scrolls)

  assert.ok(Math.abs(layout.menuRight - layout.listRight) <= 1)

  assert.ok(layout.listRight - layout.rowRight >= 8)

  assert.ok(layout.gap >= 8)

  await menu.screenshot({ path: join(tmpdir(), 'coder-access-groups.png') })

  await page.setViewportSize({ width: 1366, height: 441 })

  await page.waitForFunction(() => {
    const menu = document.querySelector('.omni-model-menu')
    const header = document.querySelector('.omni-header')
    const dock = document.querySelector('.omni-dock')

    if (!menu || !header || !dock) {
      return false
    }
    const bounds = menu.getBoundingClientRect()

    return (
      bounds.top >= header.getBoundingClientRect().bottom + 8 &&
      bounds.bottom <= dock.getBoundingClientRect().top
    )
  })

  await menu.getByText('API 接入管理', { exact: true }).waitFor()

  assert.equal(
    await menu
      .locator('.cli-options')
      .evaluate((list) => list.scrollHeight > list.clientHeight),
    true,
  )

  await menu.screenshot({
    path: join(tmpdir(), 'coder-access-short-window.png'),
  })

  const input = page.locator('.single-screen-composer textarea:visible')
  const removedProvider = menu
    .getByRole('group', { name: 'CLI 账号', exact: true })
    .getByRole('menuitemradio')
    .nth(1)
  const removedLabel = await removedProvider.getAttribute('aria-label')

  await input.fill('切换接入时保留草稿')

  providers.splice(providers.indexOf('codex2'), 1)

  await removedProvider.click()

  await menu
    .getByText('此接入已不可用，请选择其他模型，或添加 API / 本地模型。', {
      exact: true,
    })
    .waitFor()

  assert.ok(removedLabel)

  assert.equal(
    await menu
      .getByRole('menuitemradio', { name: removedLabel, exact: true })
      .count(),
    0,
  )

  assert.equal(await input.inputValue(), '切换接入时保留草稿')

  assert.equal(actions.includes('device.switchCli'), false)

  await download.click()

  await download.getByText('下载中 35%', { exact: true }).waitFor()

  assert.equal(await download.isDisabled(), true)

  grok = { ...grok, updating: false, error: '下载连接断开' }

  await menu.getByText('下载连接断开', { exact: true }).waitFor()

  await download.getByText('重试下载', { exact: true }).waitFor()

  await download.click()

  await download.getByText('下载中 35%', { exact: true }).waitFor()

  assert.equal(installs, 2)

  grok = tool('grok', { installed: true, current: '1.2.3' })

  providers.push('grok')

  event('cli.catalogChanged', { providers })

  const login = menu.getByRole('menuitemradio', { name: new RegExp('Grok') })

  await login.waitFor()

  assert.equal(await download.count(), 0)

  await login.click()

  await page.locator('.cli-login:visible').waitFor()

  assert.equal(provider, 'grok')

  assert.equal(actions.includes('auth.login'), false)
})

test('发送确认后停止转圈，等待首段输出时仍可停止', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1366, height: 786 } })

  page.setDefaultTimeout(20000)
  const project = {
    id: 'assistant-workspace',
    name: '小R工作目录',
    path: 'D:/fixture',
  }
  const thread = {
    id: 'slow-chat',
    projectId: project.id,
    name: '新会话',
    turns: [],
  }
  const firstStart = Promise.withResolvers()
  const sent = []
  const interrupted = []
  const { event } = await connectFixture(page, false, 'default', false, {
    'project.list': [project],
    'project.chat': project,
    'thread.start': thread,
    'turn.start': async ({ text }) => {
      sent.push(text)

      if (sent.length === 1) {
        await firstStart.promise
      }

      return { id: 'turn-' + sent.length, status: 'inProgress', items: [] }
    },
    'turn.interrupt': (request) => {
      interrupted.push(request)

      event('turn.completed', {
        threadId: thread.id,
        turn: { id: request.turnId, status: 'interrupted', items: [] },
      })
    },
  })

  await page.goto(origin, { timeout: 90000 })
  const input = page.locator('.single-screen-composer textarea:visible')
  const button = page.locator('.single-screen-composer .submit-button:visible')
  const spinner = button.locator('.submit-loading')

  await input.fill('等候首段输出')

  await button.click()

  try {
    await button.and(page.getByRole('button', { name: '正在发送任务' })).waitFor()

    await spinner.waitFor()

    assert.equal(await button.isDisabled(), true)
  } finally {
    firstStart.resolve()
  }

  await button.and(page.getByRole('button', { name: '停止任务' })).waitFor()

  await spinner.waitFor({ state: 'detached' })

  assert.equal(await button.isEnabled(), true)

  event('turn.item', {
    threadId: thread.id,
    turnId: 'turn-1',
    item: { id: 'reply', type: 'agentMessage', text: '' },
  })

  const chat = page.locator('.chat-viewport:visible')

  await chat.getByText('等候首段输出', { exact: true }).waitFor()

  assert.equal(await spinner.count(), 0)

  event('turn.delta', {
    threadId: thread.id,
    turnId: 'turn-1',
    itemId: 'reply',
    type: 'agentMessage',
    delta: '模型开始输出',
  })

  await chat.getByText('模型开始输出', { exact: true }).waitFor()

  await spinner.waitFor({ state: 'detached' })

  assert.equal(await button.getAttribute('aria-label'), '停止任务')

  event('turn.completed', {
    threadId: thread.id,
    turn: { id: 'turn-1', status: 'completed', items: [] },
  })

  await input.fill('在首段输出前停止')

  await button.and(page.getByRole('button', { name: '发送任务' })).click()

  await button.and(page.getByRole('button', { name: '停止任务' })).waitFor()

  assert.equal(await spinner.count(), 0)

  await button.click()

  await button.and(page.getByRole('button', { name: '发送任务' })).waitFor()

  await spinner.waitFor({ state: 'detached' })

  await input.fill('首段输出前请求失败')

  await button.click()

  await button.and(page.getByRole('button', { name: '停止任务' })).waitFor()

  assert.equal(await spinner.count(), 0)

  event('turn.completed', {
    threadId: thread.id,
    turn: {
      id: 'turn-3',
      status: 'failed',
      error: '模型请求失败',
      items: [],
    },
  })

  await chat.getByText('模型请求失败', { exact: true }).waitFor()

  await spinner.waitFor({ state: 'detached' })

  assert.deepEqual(sent, [
    '等候首段输出',
    '在首段输出前停止',
    '首段输出前请求失败',
  ])

  assert.deepEqual(interrupted, [
    { threadId: thread.id, projectId: project.id, turnId: 'turn-2' },
  ])
})

test('基础和全能模式的发送全部引导与文件变更同行，右边与队列对齐', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())

  const page = await browser.newPage({
    viewport: { width: 1366, height: 794 },
    reducedMotion: 'reduce',
  })

  page.setDefaultTimeout(8000)

  const threadId = 'running'
  const projectId = 'fixture'
  const turnId = 'active-turn'
  const sent = []
  const finishSecond = Promise.withResolvers()
  const entries = ['第一条引导', '第二条引导'].map((text, index) => ({
    id: 'guidance-' + index,
    threadId,
    projectId,
    text,
    status: 'pending',
    error: '',
    attachments: [],
  }))
  const thread = {
    id: threadId,
    projectId,
    name: '正在修改文件',
    updatedAt: Date.now(),
    running: true,
    turns: [
      {
        id: turnId,
        status: 'inProgress',
        items: [
          {
            id: 'reply',
            type: 'agentMessage',
            text: '正在处理文件。\n\n'.repeat(90),
          },
          {
            id: 'edited',
            type: 'fileChange',
            status: 'completed',
            changes: Array.from({ length: 11 }, (_, index) => ({
              path: 'example-' + index + '.txt',
              diff:
                '@@ -1,450 +1,450 @@\n' +
                '-old\n'.repeat(450) +
                '+new\n'.repeat(450),
            })),
            text: '',
          },
        ],
      },
    ],
  }

  await connectFixture(page, false, 'default', true, {
    'device.status': { cliProvider: 'codex', capabilities: ['turn.steer'] },
    'thread.resume': {
      thread,
      activeTurnId: turnId,
      approvals: [],
      promptQueue: {
        threadId,
        revision: 1,
        entries,
        acceptedIds: entries.map(({ id }) => id),
      },
    },
    'promptQueue.steer': async (request) => {
      sent.push(request)

      if (sent.length === 2) {
        await finishSecond.promise
      }

      return {
        threadId,
        revision: sent.length + 1,
        entries: entries.slice(sent.length),
        acceptedIds: entries.map(({ id }) => id),
      }
    },
  })

  await page.goto(origin, { timeout: 90000 })

  await page.getByRole('button', { name: '会话进展', exact: true }).click()

  await page
    .getByRole('region', { name: '项目进展' })
    .locator('.omni-task')
    .first()
    .click()

  const send = page.getByRole('button', { name: '发送全部引导', exact: true })
  const fileChanges = page.getByLabel('查看文件变更')
  const queue = page.locator('.prompt-queue')
  const jump = page.locator('.jump-latest:not(.jump-latest-hidden)')

  await send.waitFor()

  const viewport = page.locator('.chat-viewport:visible')

  await viewport.evaluate((element) => {
    element.scrollTop = 0
  })

  await jump.waitFor()

  await jump.locator('.jump-latest-label').waitFor()

  const jumpWidth = (await jump.boundingBox()).width
  const sendWidth = (await send.boundingBox()).width

  for (const width of [1366, 480, 390, 320]) {
    await page.setViewportSize({ width, height: 794 })
    const [buttonBox, fileBox, queueBox, jumpBox] = await Promise.all([
      send.boundingBox(),
      fileChanges.boundingBox(),
      queue.boundingBox(),
      jump.boundingBox(),
    ])

    assert.ok(
      Math.abs(
        jumpBox.y + jumpBox.height / 2 - fileBox.y - fileBox.height / 2,
      ) <= 1,
      `回到最新和文件变更应同行，窗口 ${width}px`,
    )

    assert.ok(jumpBox.x + jumpBox.width <= fileBox.x)

    assert.ok(jumpBox.x >= queueBox.x)

    assert.equal(jumpBox.width, jumpWidth)

    assert.equal(buttonBox.width, sendWidth)

    assert.ok(
      Math.abs(
        buttonBox.y + buttonBox.height / 2 - fileBox.y - fileBox.height / 2,
      ) <= 1,
    )

    assert.ok(
      Math.abs(buttonBox.x + buttonBox.width - queueBox.x - queueBox.width) <=
        1,
    )

    assert.ok(fileBox.x + fileBox.width <= buttonBox.x)

    assert.ok(buttonBox.y + buttonBox.height <= queueBox.y)

    assert.equal(await queue.locator('.queue-steer-all').count(), 0)
  }

  const label = fileChanges.locator('.changes-pill-label')

  assert.ok(
    await label.evaluate((element) => {
      const style = getComputedStyle(element)
      const button = element.parentElement
      const buttonStyle = getComputedStyle(button)
      const availableHeight =
        button.clientHeight - parseFloat(buttonStyle.paddingTop) - parseFloat(buttonStyle.paddingBottom)

      return (
        style.textOverflow === 'ellipsis' &&
        style.whiteSpace === 'nowrap' &&
        element.scrollWidth > element.clientWidth &&
        element.clientHeight <= availableHeight
      )
    }),
  )

  await fileChanges.click()

  await page
    .getByRole('dialog', { name: '本轮文件变更' })
    .getByText('example-0.txt', { exact: true })
    .waitFor()

  await fileChanges.click()

  await page.getByRole('button', { name: '返回基础模式', exact: true }).click()

  await send.waitFor()

  for (const width of [1366, 480, 390, 320]) {
    await page.setViewportSize({ width, height: 794 })
    const [buttonBox, fileBox, queueBox] = await Promise.all([
      send.boundingBox(),
      fileChanges.boundingBox(),
      queue.boundingBox(),
    ])

    assert.ok(
      Math.abs(
        buttonBox.y + buttonBox.height / 2 - fileBox.y - fileBox.height / 2,
      ) <= 1,
      `基础模式的引导按钮应与文件变更同行，窗口 ${width}px`,
    )

    assert.ok(
      Math.abs(buttonBox.x + buttonBox.width - queueBox.x - queueBox.width) <=
        1,
      `基础模式的引导按钮应与队列右边缘对齐，窗口 ${width}px，` +
        JSON.stringify({ buttonBox, queueBox }),
    )

    assert.ok(fileBox.x + fileBox.width <= buttonBox.x)

    assert.ok(buttonBox.y + buttonBox.height <= queueBox.y)

    assert.equal(
      await send.evaluate(
        (button) => getComputedStyle(button.parentElement).position,
      ),
      'absolute',
    )
  }

  await send.click()

  try {
    await queue
      .getByText('第一条引导', { exact: true })
      .waitFor({ state: 'detached' })

    await queue.getByText('第二条引导', { exact: true }).waitFor()

    assert.equal(await page.locator('.queue-steer-all').count(), 0)
  } finally {
    finishSecond.resolve()
  }

  await queue.waitFor({ state: 'hidden' })

  assert.deepEqual(
    sent.map(({ id, expectedTurnId }) => [id, expectedTurnId]),
    [
      ['guidance-0', turnId],
      ['guidance-1', turnId],
    ],
  )
})

test('会话进展只记住固定状态，切换模式和刷新后都能恢复', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())

  const page = await browser.newPage({ reducedMotion: 'reduce' })
  const progress = page.getByRole('button', { name: '会话进展', exact: true })
  const panel = page.getByRole('region', { name: '项目进展' })
  const basic = page.getByRole('button', { name: '返回基础模式', exact: true })
  const omni = page.getByRole('button', {
    name: '开启小R全能模式',
    exact: true,
  })

  await connectFixture(page)

  await page.goto(origin, { timeout: 90000 })

  await progress.dblclick()

  await panel.waitFor()

  assert.equal(await progress.getAttribute('aria-pressed'), 'true')

  await basic.click()

  await panel.waitFor({ state: 'hidden' })

  await omni.click()

  assert.equal(await progress.getAttribute('aria-pressed'), 'true')

  await panel.waitFor()

  await page.reload({ timeout: 90000 })

  await panel.waitFor()

  assert.equal(await progress.getAttribute('aria-pressed'), 'true')

  await progress.dblclick()

  assert.equal(await progress.getAttribute('aria-pressed'), 'false')

  assert.equal(await panel.isVisible(), true)

  await basic.click()

  await omni.click()

  await progress.waitFor()

  assert.equal(await progress.getAttribute('aria-expanded'), 'false')

  await progress.click()

  await panel.waitFor()

  await page.reload({ timeout: 90000 })

  await progress.waitFor()

  assert.equal(await progress.getAttribute('aria-pressed'), 'false')

  assert.equal(await progress.getAttribute('aria-expanded'), 'false')
})

test('历史会话在右侧浮动，可独立固定、恢复和关闭', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())

  const page = await browser.newPage({
    viewport: { width: 1240, height: 720 },
    reducedMotion: 'reduce',
  })
  const history = page.getByRole('button', { name: '历史会话', exact: true })
  const progress = page.getByRole('button', { name: '会话进展', exact: true })
  const historyPanel = page.getByRole('region', { name: '历史会话' })
  const progressPanel = page.getByRole('region', { name: '项目进展' })

  await connectFixture(page)

  await page.goto(origin, { timeout: 90000 })

  await history.click()

  await historyPanel.waitFor()

  await page.mouse.click(600, 175)

  await historyPanel.waitFor({ state: 'hidden' })

  await progress.dblclick()

  await history.dblclick()

  await historyPanel.waitFor()

  await progressPanel.waitFor()

  assert.equal(await history.getAttribute('aria-pressed'), 'true')

  assert.equal(await progress.getAttribute('aria-pressed'), 'true')

  await page.mouse.click(600, 175)

  assert.ok(await historyPanel.isVisible())

  await page.getByRole('button', { name: '返回基础模式', exact: true }).click()

  await historyPanel.waitFor({ state: 'hidden' })

  await page
    .getByRole('button', { name: '开启小R全能模式', exact: true })
    .click()

  await historyPanel.waitFor()

  await page.reload({ timeout: 90000 })

  await historyPanel.waitFor()

  assert.equal(await history.getAttribute('aria-pressed'), 'true')

  const historyList = historyPanel.locator('.omni-history-list')
  const [panelBounds, toolbarBounds] = await Promise.all([
    historyPanel.boundingBox(),
    page.locator('.omni-dock-rail').boundingBox(),
  ])
  const toolbarGap = toolbarBounds.y - panelBounds.y - panelBounds.height

  assert.ok(toolbarGap >= 0 && toolbarGap <= 12, String(toolbarGap))

  await historyList.evaluate((list) => {
    const entries = document.createElement('div')

    entries.dataset.testHistoryEntries = ''

    entries.style.cssText = 'height: 1000px; flex: none'

    list.append(entries)
  })
  const regularHeight = (await historyPanel.boundingBox()).height

  await page.setViewportSize({ width: 1240, height: 960 })

  await page.waitForFunction(
    (height) =>
      document.querySelector('#omni-history-panel').getBoundingClientRect()
        .height > height,
    regularHeight,
  )

  assert.ok((await historyPanel.boundingBox()).height > 404)

  await page.setViewportSize({ width: 604, height: 803 })

  // 通知区测量尚未更新时，两个面板仍应在顶栏和底栏之间。
  await page.locator('.omni-side-panels').evaluate((panels) => {
    panels.style.setProperty('--omni-notice-top', '8px')

    panels.style.setProperty('--omni-notice-height', '0px')
  })

  for (const panel of [historyPanel, progressPanel]) {
    const bounds = await panel.boundingBox()
    const headerBounds = await page.locator('.omni-header').boundingBox()
    const dockBounds = await page.locator('.omni-dock-rail').boundingBox()
    const heading = await panel.locator('.omni-floating-title').boundingBox()

    assert.ok(bounds.y >= headerBounds.y + headerBounds.height)

    assert.ok(bounds.height > heading.height)

    assert.ok(bounds.y + bounds.height <= dockBounds.y)
  }

  await page.setViewportSize({ width: 320, height: 568 })

  await historyList.evaluate((list) => {
    list.scrollTop = list.scrollHeight
  })

  assert.ok(await historyList.evaluate((list) => list.scrollTop > 0))

  const [left, right] = await Promise.all([
    progressPanel.boundingBox(),
    historyPanel.boundingBox(),
  ])

  assert.ok(left.x >= 0 && left.x + left.width <= right.x)

  assert.ok(right.x + right.width <= 320 && right.y + right.height < 568)

  await historyList.locator('[data-test-history-entries]').evaluate((entries) =>
    entries.remove(),
  )

  await history.dblclick()

  assert.equal(await history.getAttribute('aria-pressed'), 'false')

  await historyPanel.waitFor()

  await page.keyboard.press('Escape')

  await historyPanel.waitFor({ state: 'hidden' })

  assert.ok(await progressPanel.isVisible())

  await history.dblclick()

  await historyPanel.getByRole('button', { name: '关闭历史会话' }).click()

  await page.reload({ timeout: 90000 })

  await history.waitFor()

  assert.equal(await history.getAttribute('aria-expanded'), 'false')

  assert.equal(await progress.getAttribute('aria-pressed'), 'true')
})

test('底栏按住拖动时左右让位，松手保存顺序并保留普通点击', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())

  const page = await browser.newPage({
    viewport: { width: 1024, height: 640 },
    reducedMotion: 'no-preference',
  })
  const dock = page.getByRole('group', { name: '小R全能模式功能' })
  const buttons = dock.getByRole('button')
  const settings = dock.getByRole('button', { name: '打开设置', exact: true })
  const dialog = page.locator('.settings-dialog')
  const order = () =>
    buttons.evaluateAll((items) =>
      items.map((button) => button.getAttribute('aria-label')),
    )

  await connectFixture(page)

  await page.goto(origin, { timeout: 90000 })

  await settings.waitFor()

  await page.locator('#startup-cover').waitFor({ state: 'detached' })

  const initial = await order()
  const movedLeft = [
    ...initial.slice(0, 3),
    '打开设置',
    ...initial.slice(3, 8),
    ...initial.slice(9),
  ]
  const passed = await center(buttons.nth(3))
  const start = await center(settings)

  await buttons.nth(3).evaluate((button) => {
    button.addEventListener('transitionrun', (event) => {
      if (event.propertyName === 'translate') {
        button.dataset.shifted = 'true'
      }
    })
  })

  await page.mouse.move(start.x, start.y)

  await page.mouse.down()

  await page.mouse.move(passed.x, start.y, { steps: 12 })

  await page.waitForFunction(() => {
    const button = document.querySelector('.omni-dock-button[data-shifted]')

    return button && parseFloat(getComputedStyle(button).translate) > 0
  })

  assert.ok(Math.abs((await center(settings)).x - passed.x) < 2)

  await page.mouse.up()

  assert.deepEqual(await order(), movedLeft)

  assert.equal(await dialog.isVisible(), false)

  await page.setViewportSize({ width: 390, height: 740 })
  const narrowStart = await center(settings)
  const narrowTarget = await center(buttons.nth(6))
  const movedRight = [
    ...movedLeft.slice(0, 3),
    ...movedLeft.slice(4, 7),
    '打开设置',
    ...movedLeft.slice(7),
  ]

  await page.mouse.move(narrowStart.x, narrowStart.y)

  await page.mouse.down()

  await page.mouse.move(narrowTarget.x, narrowStart.y, { steps: 10 })

  await page.waitForFunction(() => {
    const button = document.querySelector(
      '.omni-dock-reordering > :nth-child(5)',
    )

    return button && parseFloat(getComputedStyle(button).translate) < 0
  })

  await page.mouse.up()

  assert.deepEqual(await order(), movedRight)

  assert.equal(await dialog.isVisible(), false)

  const cancelStart = await center(settings)

  await page.mouse.move(cancelStart.x, cancelStart.y)

  await page.mouse.down()

  await page.mouse.move(0, cancelStart.y, { steps: 8 })

  await dock.locator('.omni-dock-dragged').waitFor()

  await page.keyboard.press('Escape')

  await page.mouse.up()

  assert.deepEqual(await order(), movedRight)

  assert.equal(await dialog.isVisible(), false)

  const sameSlot = await center(settings)

  await page.mouse.move(sameSlot.x, sameSlot.y)

  await page.mouse.down()

  await page.mouse.move(sameSlot.x + 8, sameSlot.y)

  await dock.locator('.omni-dock-dragged').waitFor()

  await page.mouse.up()

  assert.deepEqual(await order(), movedRight)

  assert.equal(await dialog.isVisible(), false)

  await settings.click()

  await dialog.waitFor()

  await page.reload()

  await settings.waitFor()

  assert.deepEqual(await order(), movedRight)

  assert.equal(await dialog.isVisible(), false)
})

test('知识库、设置和工作目录在等待时显示加载提示', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())

  const page = await browser.newPage({ reducedMotion: 'reduce' })
  const folders = Promise.withResolvers()
  const knowledgeCode = Promise.withResolvers()
  const settingsCode = Promise.withResolvers()
  const knowledgeData = Promise.withResolvers()

  for (const [component, gate] of [
    ['PersonalKnowledgePage', knowledgeCode],
    ['UserSettingsPanel', settingsCode],
  ]) {
    await page.route('**/' + component + '.vue', async (route) => {
      await gate.promise

      await route.continue()
    })
  }

  await connectFixture(page, false, 'default', false, {
    'project.list': () => folders.promise,
    'knowledge.status': () => knowledgeData.promise,
  })

  await page.goto(origin, { timeout: 90000 })

  const dock = page.getByRole('group', { name: '小R全能模式功能' })

  await dock.getByRole('button', { name: '工作目录', exact: true }).click()

  const directory = page.getByRole('region', { name: '工作目录' })
  const directoryLoading = directory.getByText('正在加载工作目录…')

  await directoryLoading.waitFor()

  folders.resolve([{ id: 'waited', name: '已读取的工作目录', path: 'D:/fixture' }])

  await directory.getByText('已读取的工作目录').waitFor()

  await directoryLoading.waitFor({ state: 'hidden' })

  await page.keyboard.press('Escape')

  await dock.getByRole('button', { name: '知识库', exact: true }).click()

  const moduleLoading = page.getByRole('status').getByText('正在加载…', { exact: true })

  await moduleLoading.waitFor()

  knowledgeCode.resolve()

  const libraryLoading = page.getByRole('status').getByText('正在读取个人知识库…')

  await libraryLoading.waitFor()

  knowledgeData.resolve({
    sources: [],
    documents: [],
    models: [],
    settings: { dailyEnabled: false, dailyTime: '21:00', modelId: '' },
  })

  await page.getByText('还没有资料', { exact: true }).waitFor()

  await libraryLoading.waitFor({ state: 'hidden' })

  await dock.getByRole('button', { name: '打开设置', exact: true }).click()

  const settings = page.getByRole('dialog', { name: '设置', exact: true })

  await settings.getByRole('status').getByText('正在加载…').waitFor()

  settingsCode.resolve()

  await settings.getByText('外观主题', { exact: true }).waitFor()

  await settings.getByText('正在加载…', { exact: true }).waitFor({ state: 'hidden' })

  await settings.getByLabel('关闭设置', { exact: true }).click()

  await settings.waitFor({ state: 'hidden' })
})

test('顶部返回按钮悬停时不挤动工具栏', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())

  const page = await browser.newPage({
    viewport: { width: 1366, height: 803 },
    reducedMotion: 'reduce',
  })

  await connectFixture(page)

  await page.goto(origin, { timeout: 90000 })
  const header = page.locator('.omni-header')
  const back = header.getByRole('button', { name: '返回基础模式', exact: true })
  const label = back.locator('.omni-back-label')

  await back.waitFor()

  await header.getByRole('button', { name: '设备已连接，打开连接设置' }).waitFor()

  await page.evaluate(() => document.fonts.ready)

  for (const width of [1366, 609, 579, 320]) {
    await page.setViewportSize({ width, height: 803 })

    await page.waitForFunction(
      (expected) => document.querySelector('.workspace')?.style.getPropertyValue('--viewport-width') === expected + 'px',
      width,
    )

    await page.mouse.move(2, 200)

    const buttonBounds = await back.boundingBox()
    const headerBounds = await header.boundingBox()
    const deviceBounds = await header.locator('.omni-device').boundingBox()

    await back.hover()

    assert.deepEqual(await back.boundingBox(), buttonBounds)

    assert.deepEqual(await header.boundingBox(), headerBounds)

    assert.deepEqual(
      await header.locator('.omni-device').boundingBox(),
      deviceBounds,
    )

    const expanded = await label.boundingBox()

    assert.ok(expanded.width > 0 && expanded.x >= 0)

    await page.mouse.move(expanded.x + expanded.width / 2, expanded.y + expanded.height / 2)

    assert.deepEqual(await label.boundingBox(), expanded)

    assert.equal(await label.textContent(), '返回基础模式')
  }

  await page.getByRole('button', { name: '知识库', exact: true }).click()

  const returnToChat = header.getByRole('button', { name: '返回会话', exact: true })

  await returnToChat.waitFor()

  await page.mouse.move(2, 200)

  await page.keyboard.press('Tab')

  await returnToChat.focus()

  const returnLabel = returnToChat.locator('.omni-back-label')

  assert.ok((await returnLabel.boundingBox()).width > 0)

  assert.equal(await returnLabel.textContent(), '返回会话')

  await returnToChat.press('Enter')

  await back.waitFor()

  await page.setViewportSize({ width: 609, height: 803 })

  await back.hover()

  await label.click()

  await page.getByRole('button', { name: '开启小R全能模式' }).waitFor()
})

test('桌面网速与资源面板共用读取间隔，有会话时在标题左侧分两行', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CODER_TEST_CHROME })

  t.after(() => browser.close())

  for (const platform of ['Windows NT 10.0; Win64; x64', 'Macintosh; Intel Mac OS X 10_15_7', 'X11; Linux x86_64']) {
    await t.test(platform, async (scenario) => {
      const page = await browser.newPage({
        viewport: { width: 1366, height: 786 },
        userAgent: `Mozilla/5.0 (${platform}) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36`,
        reducedMotion: 'reduce',
      })

      scenario.after(() => page.close())

      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 0 })
      })

      let sessionTitle = ''
      let downloadRate = 1200
      let revision = 1
      const requests = []
      const fixture = await connectFixture(page, true, 'default', false, {
        'device.status': { cliProvider: 'codex', capabilities: ['assistant', 'device.memory', 'device.processMemory'] },
        'device.resourceMonitorStatus': { enabled: true, intervalSeconds: 30 },
        'device.memory': () => {
          requests.push(Date.now())

          return {
            totalBytes: 1024,
            availableBytes: 512,
            updatedAt: Date.now(),
            network: {
              receivedBytes: 1000000,
              sentBytes: 400000,
              downloadBytesPerSecond: downloadRate,
              uploadBytesPerSecond: 600,
            },
          }
        },
        'assistant.state': ({ session }) => ({
          revision,
          turns: [],
          activeSessions: sessionTitle ? [{ id: session, title: sessionTitle, updatedAt: Date.now() }] : [],
        }),
      })

      await page.goto(origin, { timeout: 90000 })

      const header = page.locator('.omni-header')
      const meter = header.locator('.desktop-network')
      const down = meter.locator('.desktop-network-down')
      const up = meter.locator('.desktop-network-up')
      const first = down.filter({ hasText: '1.2 kB/s' })

      try {
        await first.waitFor({ timeout: 8000 })
      } catch (error) {
        throw new Error(JSON.stringify({
          requests: fixture.actions.slice(0, 45),
          header: await header.textContent({ timeout: 2000 }).catch(() => ''),
          browser: await page.evaluate(() => ({
            ua: navigator.userAgent,
            touch: navigator.maxTouchPoints,
            meter: document.querySelector('.desktop-network')?.outerHTML,
          })),
        }), { cause: error })
      }

      const firstMeter = await meter.boundingBox()
      const device = await header.locator('.omni-device').boundingBox()

      assert.ok(firstMeter.x >= 12 && firstMeter.x <= 20)

      assert.ok(Math.abs(firstMeter.y + firstMeter.height / 2 - device.y - device.height / 2) < 3)

      assert.equal((await down.boundingBox()).y, (await up.boundingBox()).y)

      await meter.click()

      const resources = page.getByRole('dialog', { name: '电脑资源' })

      await resources.getByText('↓ 1.2 kB/s', { exact: true }).waitFor()

      const readsBeforeChange = requests.length

      downloadRate = 2400

      fixture.event('device.resourceMonitor.changed', { enabled: true, intervalSeconds: 1 })

      await resources.getByText('↓ 2.4 kB/s', { exact: true }).waitFor()

      assert.ok(requests.length > readsBeforeChange)

      await resources.getByLabel('关闭电脑资源').click()

      await page.setViewportSize({ width: 579, height: 701 })

      await meter.waitFor({ state: 'hidden' })
      assert.ok((await header.boundingBox()).height <= 65, '首页顶部只占一行')

      await header.locator('.computer-memory').click({ timeout: 5000 })
      await resources.getByRole('button', { name: '网络', exact: true }).click()
      await resources.getByText('↓ 2.4 kB/s', { exact: true }).waitFor()
      await resources.getByLabel('关闭电脑资源').click()

      sessionTitle = '有会话时的标题'

      revision += 1

      fixture.event('assistant.changed', {})

      const title = header.getByText(sessionTitle, { exact: true })

      await title.waitFor()
      await page.setViewportSize({ width: 494, height: 701 })

      assert.ok((await header.boundingBox()).height <= 110, '有会话时顶部紧贴标题')
      assert.equal(await meter.isVisible(), false)

      await page.setViewportSize({ width: 579, height: 701 })
      await page.getByRole('button', { name: '知识库', exact: true }).click()
      const navigation = page.getByRole('group', { name: '知识库导航' })

      await navigation.getByRole('button', { name: '笔记', exact: true }).click()
      await page.locator('.knowledge-title').getByText('笔记与复盘').waitFor()

      assert.ok((await header.boundingBox()).height <= 65, '知识库顶部只占一行')
      assert.equal(await meter.isVisible(), false)

      await header.getByRole('button', { name: '返回会话' }).click()
      await title.waitFor()
      await page.setViewportSize({ width: 1366, height: 786 })
      await meter.waitFor()

      const stacked = await meter.boundingBox()
      const heading = await title.boundingBox()

      assert.ok((await down.boundingBox()).y < (await up.boundingBox()).y)

      assert.ok(stacked.x + stacked.width <= heading.x && stacked.y < heading.y + heading.height && heading.y < stacked.y + stacked.height)

      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })

        document.dispatchEvent(new Event('visibilitychange'))
      })

      await down.filter({ hasText: '—' }).waitFor()

      const hiddenAt = requests.length

      await new Promise((resolve) => setTimeout(resolve, 1200))

      assert.equal(requests.length, hiddenAt)

      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })

        document.dispatchEvent(new Event('visibilitychange'))
      })

      await down.filter({ hasText: '2.4 kB/s' }).waitFor()

      assert.ok(requests.length > hiddenAt)

      await header.getByRole('button', { name: '返回基础模式' }).click()

      await page.getByRole('button', { name: '开启小R全能模式' }).waitFor()

      assert.equal(await page.locator('.desktop-network').count(), 0)
    })
  }
})
