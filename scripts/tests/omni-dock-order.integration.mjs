import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright-core'

const origin = process.env.CODER_H5_TEST_URL || 'http://127.0.0.1:9006'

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
 */
async function connectFixture(
  page,
  assistant = false,
  workspaceEffect = 'default',
  withStatus = false,
  extraResponses = {},
) {
  const actions = []
  const threads = new Map()
  let activeSocket

  await page.addInitScript((effect) => {
    localStorage.setItem(
      'coder:preferences:v1',
      JSON.stringify({
        agentUrl: 'ws://127.0.0.1:19438',
        agentToken: 'dock-test',
        workspaceEffect: effect,
      }),
    )
  }, workspaceEffect)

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
    'knowledge.source': ({ id }) => ({ ...sources.find((item) => item.id === id), text: '资料正文' }),
    'knowledge.document': ({ id }) => ({ ...documents.find((item) => item.id === id), markdown: '笔记正文' }),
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

  await preview.getByText('笔记正文').waitFor()

  await preview.getByLabel(new RegExp('^关闭')).click()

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

  await sourceRow.locator('.knowledge-muted').click()

  await preview.getByText('资料正文').waitFor()

  await preview.getByLabel(new RegExp('^关闭')).click()

  await sourceRow.getByLabel('删除资料：测试资料 32').click()
  const deletion = page.getByRole('dialog', { name: '删除资料' })

  await deletion.waitFor()

  assert.equal(actions.filter((action) => action === 'knowledge.source').length, 1)

  await deletion.getByText('取消', { exact: true }).click()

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

  await page.getByRole('region', { name: '最近资料' }).waitFor()
})

test('发送全部引导在文件变更一行，右边与队列对齐', async (t) => {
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
    'promptQueue.steer': (request) => {
      sent.push(request)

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

  await send.click()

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
