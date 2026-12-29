import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { WebSocketServer } from 'ws'

const origin = process.env.CODER_H5_TEST_URL || 'http://127.0.0.1:9006'
const longProjectName = '项目丙跨端布局与项目会话进展验收'.repeat(3)
const projects = [
  {
    id: 'assistant-workspace',
    name: '小R工作目录',
    path: 'D:\\fixture\\assistant-workspace',
  },
  { id: 'alpha', name: '项目甲', path: 'D:\\fixture\\alpha' },
  { id: 'beta', name: '项目乙', path: 'D:\\fixture\\beta' },
  { id: 'gamma', name: longProjectName, path: 'D:\\fixture\\gamma' },
  ...Array.from({ length: 10 }, (_, index) => ({
    id: 'extra-' + (index + 1),
    name: '额外项目 ' + (index + 1),
    path: 'D:\\fixture\\extra-' + (index + 1),
  })),
]

test('全能模式保存选项、保留草稿、发送到选中项目并打开任务进展', async (t) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })

  await new Promise((resolve, reject) =>
    server.once('listening', resolve).once('error', reject),
  )

  t.after(() => {
    for (const socket of server.clients) {
      socket.terminate()
    }

    return new Promise((resolve) => server.close(resolve))
  })

  const calls = []
  const threads = new Map(
    Array.from({ length: 7 }, (_, index) => {
      const id = 'history-' + index

      return [
        id,
        {
          id,
          projectId: 'assistant-workspace',
          name: '小R历史会话 ' + (index + 1),
          turns: [],
          updatedAt: Date.now() - (index + 1) * 10000,
        },
      ]
    }),
  )
  let required = false
  let defaultDirectoryUnavailable = false
  let activeProvider = 'codex'
  let pendingThreadRead
  const apiId = 'api-' + 'a'.repeat(32)
  const localId = 'api-' + 'b'.repeat(32)
  let apiUsageReads = 0
  const startup = Promise.withResolvers()
  let awaitingStartup = true
  const model = {
    id: 'fixture-model',
    name: '测试模型',
    efforts: ['low'],
    defaultEffort: 'low',
    isDefault: true,
  }
  const adjustableModel = {
    id: 'fixture-adjustable',
    name: '可调档位测试模型',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'low',
    isDefault: false,
    fastServiceTier: 'priority',
  }

  const responses = {
    'device.status': {
      cliProvider: 'codex',
      cliProviders: [
        'codex',
        'codex2',
        'codex3',
        'claude',
        'gemini',
        'grok',
        apiId,
        localId,
      ],
      capabilities: [
        'thread.read',
        'thread.context',
        'thread.compact',
        'thread.permission',
        'thread.permission.ask',
        'auth.status',
        'auth.login',
        'device.cliActivity',
        'device.switchCli',
        'device.battery',
        'device.temperature',
        'device.memory',
        'usage.read',
        'api.connections',
        'plugins',
        'speech.configure',
      ],
    },
    'project.list': projects,
    'device.battery': {
      status: 'available',
      percent: 61,
      charging: false,
      pluggedIn: false,
      updatedAt: Date.now(),
    },
    'device.temperature': {
      status: 'available',
      source: 'libre-hardware-monitor',
      celsius: 46,
      sensors: [],
      alertCelsius: 80,
      recoveryCelsius: 70,
      updatedAt: Date.now(),
    },
    'device.resourceMonitorStatus': { enabled: true, intervalSeconds: 30 },
    'device.memory': {
      totalBytes: 32 * 1024 ** 3,
      availableBytes: 15 * 1024 ** 3,
      updatedAt: Date.now(),
    },
    'model.list': [model, adjustableModel],
    'settings.status': { desktopPetAvailable: true },
    'device.desktopPetStatus': {
      available: true,
      enabled: true,
      visible: true,
      name: '小码',
      scale: '100',
      opacity: 100,
      layer: 'top',
      color: '#7CF5CA',
      glowColor: '#83C4FF',
      glowEnabled: true,
      motionEnabled: true,
      blinkEnabled: true,
      sampleAvailable: true,
      skins: [],
    },
    'knowledge.status': {
      sources: [
        {
          id: 'sample-note-source',
          title: '测试资料',
          type: 'document',
          date: '2026-12-19',
          daily: false,
          bytes: 32,
        },
      ],
      documents: [
        {
          id: 'sample-note',
          title: '测试笔记',
          category: 'knowledge',
          section: '思维模型',
          date: '2026-12-19',
        },
      ],
      settings: {
        dailyEnabled: false,
        dailyTime: '22:00',
        modelId: '',
        segmentModelId: 'fixture-knowledge',
        segmentAgentId: 'deleted-agent',
      },
      analysis: {
        id: 'fixture-analysis',
        sourceIds: ['sample-note-source'],
        modelId: 'fixture-knowledge',
        agentId: 'deleted-agent',
        status: 'ready',
        questions: [],
        findings: [],
      },
    },
    'knowledge.models': [{ id: 'fixture-knowledge', label: '测试知识库模型' }],
    'knowledge.source': {
      title: '测试资料',
      text: '## 资料内容\n\n用于验证阅读和编辑的背景。',
      format: 'markdown',
    },
    'knowledge.document': {
      title: '测试笔记',
      section: '思维模型',
      markdown: '## 笔记内容\n\n用于验证分组。',
    },
    'usage.read': {
      buckets: [
        {
          id: 'codex',
          name: 'Codex',
          primary: {
            usedPercent: 23,
            windowDurationMins: 300,
            resetsAt: 1792996920,
          },
        },
      ],
      fetchedAt: Date.now(),
    },
    'device.cliActivity': {
      running: ['codex2'],
      logoutProviders: ['codex', 'codex2'],
      authentication: {
        codex: 'authenticated',
        codex2: 'authenticated',
        codex3: 'required',
        claude: 'unavailable',
        gemini: 'preparing',
        grok: 'pending',
        [localId]: 'required',
      },
    },
    'mail.configuration': { configured: false },
    'speech.configuration': {
      configured: false,
      appId: '',
      secretIdConfigured: false,
      secretKeyConfigured: false,
    },
    'speech.session': { url: 'wss://asr.cloud.tencent.com/asr/v2/1?test=1' },
    'api.connections': {
      revision: 1,
      connections: [
        {
          id: apiId,
          name: '测试 DeepSeek',
          type: 'deepseek',
          baseUrl: 'https://example.invalid/v1',
          model: 'test',
          keyConfigured: true,
        },
        {
          id: localId,
          name: '本地测试模型',
          type: 'codex',
          kind: 'local',
          baseUrl: 'http://127.0.0.1:8042/v1',
          model: 'test',
          keyConfigured: false,
        },
      ],
    },
    'plugins.list': [
      {
        manifest: { id: 'sample-tool', name: '测试工具', version: '1.0.0' },
        enabled: true,
        status: 'ready',
        builtin: true,
        standalone: true,
      },
    ],
    'plugins.view': {
      title: '测试工具',
      fields: [
        { key: 'name', label: '标题', type: 'text' },
        { key: 'body', label: '正文', type: 'textarea' },
        { key: 'at', label: '时间', type: 'datetime' },
      ],
      actions: [{ id: 'save', label: '保存测试资料' }],
    },
  }

  let connectionCount = 0

  server.on('connection', (socket) => {
    connectionCount++

    socket.on('message', async (raw) => {
      const { action, requestId, payload: request } = JSON.parse(raw)

      calls.push({ action, request })
      let payload = responses[action] ?? {}

      if (action === 'device.status' || action === 'device.switchCli') {
        if (awaitingStartup) {
          await startup.promise
        }

        if (action === 'device.switchCli') {
          activeProvider = request.cliProvider
        }

        payload = { ...responses['device.status'], cliProvider: activeProvider }
      } else if (action === 'usage.read' && activeProvider === apiId) {
        apiUsageReads++

        payload = {
          buckets: [],
          fetchedAt: Date.now(),
          apiUsage: {
            unit: 'USD',
            total: 10,
            used: 5.76,
            remaining: 4.24,
            unlimited: false,
            expiresAt: null,
          },
        }
      } else if (action === 'auth.status') {
        payload = {
          state: required ? 'required' : 'authenticated',
          loginTarget: 'computer',
        }
      } else if (action === 'auth.login') {
        required = false

        payload = { state: 'authenticated' }
      } else if (action === 'project.chat') {
        payload = defaultDirectoryUnavailable
          ? null
          : projects.find(({ id }) => id === request.projectId)
      } else if (action === 'knowledge.editSource') {
        const source = responses['knowledge.status'].sources.find(
          ({ id }) => id === request.id,
        )

        Object.assign(source, { date: request.date, daily: request.daily })

        responses['knowledge.source'].text = request.text
      } else if (action === 'thread.list' || action === 'thread.archiveList') {
        payload = {
          threads: [...threads.values()].filter(
            ({ projectId }) => projectId === request.projectId,
          ),
          nextCursor: null,
        }
      } else if (action === 'thread.start') {
        payload = {
          id: 'sent-' + (threads.size + 1),
          projectId: request.projectId,
          name: '新任务',
          turns: [],
          updatedAt: Date.now(),
        }

        threads.set(payload.id, payload)
      } else if (action === 'turn.start') {
        payload = {
          id: 'turn-' + request.threadId,
          status: 'inProgress',
          items: [
            {
              type: 'userMessage',
              id: 'user-' + request.threadId,
              text: request.text,
            },
            {
              type: 'agentMessage',
              id: 'progress-' + request.threadId,
              text: '收到任务，正在处理',
            },
          ],
        }
        const thread = threads.get(request.threadId)

        if (thread) {
          if (thread.projectId === 'beta') {
            payload.items.push({
              id: 'fixture-file-change',
              type: 'fileChange',
              status: 'completed',
              text: '',
              changes: [
                { path: 'example.txt', diff: '@@ -1 +1 @@\n-旧内容\n+新内容' },
              ],
            })
          }

          thread.turns.push(payload)

          thread.running = true
        }
      } else if (action === 'thread.permission') {
        const thread = threads.get(request.threadId)

        thread.permissionMode = request.permissionMode

        payload = { threadId: thread.id, permissionMode: thread.permissionMode }
      } else if (action === 'thread.resume' || action === 'thread.read') {
        if (pendingThreadRead?.id === request.threadId) {
          await pendingThreadRead.promise
        }

        payload = {
          thread: threads.get(request.threadId),
          approvals: [],
          questions: [],
        }
      }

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

  const url = new URL(origin)

  url.hash =
    '/pages/workspace/index?' +
    new URLSearchParams({
      localSetup: JSON.stringify({
        port: server.address().port,
        token: 'omni-fixture-only',
      }),
    })
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
    args: ['--use-fake-device-for-media-stream'],
    ignoreDefaultArgs: ['--hide-scrollbars'],
  })

  t.after(() => browser.close())

  const page = await browser.newPage({
    viewport: { width: 1024, height: 640 },
    colorScheme: 'dark',
  })

  await page.addInitScript(() => {
    // 模拟 App 逻辑层缺少较新数组 API，运行会话和反复切换也必须能渲染。
    const arrayAt = Object.getOwnPropertyDescriptor(Array.prototype, 'at')

    window.restoreArrayAt = () => Object.defineProperty(Array.prototype, 'at', arrayAt)

    Reflect.deleteProperty(Array.prototype, 'at')

    const key = 'coder:preferences:v1'
    const preferences = JSON.parse(localStorage.getItem(key) || '{}')

    localStorage.setItem(
      key,
      JSON.stringify({ ...preferences, themeMode: 'system' }),
    )
  })
  const errors = []

  page.on('pageerror', (error) => errors.push(error.message))

  page.setDefaultTimeout(12000)

  await page.goto(url.href, { timeout: 90000 })
  const home = page.locator('.omni-greeting')
  const input = page.getByRole('textbox', { name: '任务输入' })
  const back = page.getByRole('button', { name: '返回基础模式', exact: true })
  const enter = page.getByRole('button', {
    name: '开启小R全能模式',
    exact: true,
  })
  const dock = page.getByRole('group', { name: '小R全能模式功能' })
  const directory = dock.getByRole('button', { name: '工作目录', exact: true })
  const selectDirectory = page.getByRole('region', {
    name: '工作目录',
    exact: true,
  })
  const progress = dock.getByRole('button', { name: '会话进展', exact: true })
  const tasks = page.getByRole('region', { name: '项目进展' })
  const send = page.getByRole('button', { name: '发送任务', exact: true })
  const history = dock.getByRole('button', { name: '历史会话', exact: true })
  const historyPanel = page.getByRole('region', {
    name: '历史会话',
    exact: true,
  })
  const taskTitle = new RegExp('^新任务')
  const directoryLabel = page.getByRole('button', { name: '查看工作目录' })
  const attachmentButton = page
    .locator('.omni-directory-controls')
    .getByRole('button', {
      name: '附件',
      exact: true,
    })

  /** 通过系统选文件入口向当前草稿添加测试附件。
   * @param name 测试文件名。
   */
  async function addAttachment(name) {
    const picker = page.waitForEvent('filechooser')

    await attachmentButton.click()

    await (
      await picker
    ).setFiles({
      name,
      mimeType: 'text/plain',
      buffer: Buffer.from('定向验收附件'),
    })

    const attachment = page
      .locator('.attachment-strip')
      .getByText(name, { exact: true })

    await attachment.waitFor()

    assert.equal(
      await attachment.evaluate((item) => item.closest('.composer-surface')),
      null,
    )
  }

  /** 通过底栏切换草稿的项目。
   * @param name 预置项目显示名称。
   */
  async function selectProject(name) {
    await directory.click()

    await selectDirectory.getByRole('button', { name, exact: true }).click()

    await selectDirectory.waitFor({ state: 'hidden' })

    await directoryLabel.getByText(name, { exact: true }).waitFor()
  }

  await t.test('连接准备完成时淡出加载提示并显示工作区', async () => {
    const cover = page.locator('.omni-startup')
    const label = cover.getByText('正在加载工作区…')
    const spinner = cover.locator('.loading-orbit--inline')

    await label.waitFor()

    assert.equal(await spinner.getAttribute('aria-hidden'), 'true')

    assert.equal(
      await spinner.evaluate((element) => getComputedStyle(element).animationName),
      'spin',
    )
    const spinnerBounds = await spinner.boundingBox()
    const labelBounds = await label.boundingBox()

    assert.ok(spinnerBounds.x + spinnerBounds.width <= labelBounds.x)

    await page.emulateMedia({ reducedMotion: 'reduce' })

    assert.equal(
      await spinner.evaluate((element) => getComputedStyle(element).animationName),
      'none',
    )

    await page.emulateMedia({ reducedMotion: 'no-preference' })

    assert.equal(await home.count(), 0)

    await cover.evaluate((element) => {
      element.addEventListener('transitionstart', (event) => {
        if (event.propertyName === 'opacity') {
          element.closest('.omni-workspace').dataset.startupFade = String(
            Boolean(element.parentElement.querySelector('.omni-greeting')),
          )
        }
      })
    })

    awaitingStartup = false

    startup.resolve()

    await home.waitFor()

    await cover.waitFor({ state: 'detached' })

    assert.equal(
      await page.locator('.omni-workspace').getAttribute('data-startup-fade'),
      'true',
    )
  })

  await t.test('三档外观特效的弹窗和浮层使用同一圆角且无外框描边', async () => {
    const settingsTrigger = dock.getByRole('button', {
      name: '打开设置',
      exact: true,
    })
    const settingsDialog = page.getByRole('dialog', {
      name: '设置',
      exact: true,
    })
    const effects = settingsDialog.getByRole('group', { name: '特效效果' })
    const quotaTrigger = page.locator('.omni-device .quota-trigger')
    const accessTrigger = dock.getByRole('button', {
      name: '模型与接入',
      exact: true,
    })
    const panels = [
      [settingsTrigger, settingsDialog],
      [quotaTrigger, page.locator('.omni-quota-popover.shown')],
      [accessTrigger, page.getByRole('region', { name: '模型与接入' })],
    ]
    const surface = (panel) =>
      panel.evaluate((element) => {
        const shell = getComputedStyle(element)
        const material = element.querySelector(':scope > .workspace-surface-layer')
        const layer = getComputedStyle(material)

        return {
          border: shell.borderTopWidth,
          radius: shell.borderRadius,
          layerRadius: layer.borderRadius,
          filter: layer.backdropFilter,
          reflection: getComputedStyle(material, '::after').maskImage,
        }
      })

    await settingsTrigger.click()

    assert.equal((await surface(settingsDialog)).border, '1px')

    await page.keyboard.press('Escape')

    await settingsDialog.waitFor({ state: 'hidden' })

    for (const [name, blur, reflective] of [
      ['柔光磨砂', 'blur(8px) saturate(1.5)', false],
      ['玻璃质感', 'blur(16px) saturate(1.8)', true],
      ['晶莹玻璃', 'blur(16px) saturate(1.8)', true],
    ]) {
      await settingsTrigger.click()

      await effects.getByRole('button', { name, exact: true }).click()

      await page.keyboard.press('Escape')

      await settingsDialog.waitFor({ state: 'hidden' })

      for (const [trigger, panel] of panels) {
        await trigger.click()
        const { border, radius, layerRadius, filter, reflection } = await surface(panel)

        assert.equal(border, '0px')

        assert.equal(layerRadius, radius)

        assert.equal(filter, blur)

        assert.equal(reflection.includes('radial-gradient'), reflective)

        await page.keyboard.press('Escape')

        await panel.waitFor({ state: 'hidden' })
      }
    }

    await settingsTrigger.click()

    await effects.getByRole('button', { name: '默认', exact: true }).click()

    await page.keyboard.press('Escape')

    await settingsDialog.waitFor({ state: 'hidden' })
  })

  await t.test('底栏档位跟随模型选择并沿内弧随按钮上浮', async () => {
    const trigger = page.locator('.omni-more-trigger')
    const panel = page.locator('.single-screen-details')
    const modelMenu = panel.locator('.model-settings-panel')
    const dots = trigger.locator('.omni-dock-effort-dot')
    const fastIcon = trigger.locator('.omni-dock-fast-icon')
    const settingsIcon = trigger.locator('.omni-dock-action-icon > .app-icon')

    await trigger.click()
    const panelBox = await panel.boundingBox()
    const triggerBox = await trigger.boundingBox()

    assert.ok(
      Math.abs(panelBox.x + panelBox.width - triggerBox.x - triggerBox.width) <=
        4,
    )

    assert.equal(await dots.count(), 0)

    assert.equal(await fastIcon.count(), 0)
    assert.equal(await settingsIcon.isVisible(), true)

    await panel.locator('.model-settings-trigger').click()

    await modelMenu
      .getByRole('button', { name: adjustableModel.name, exact: true })
      .click()

    await dots.nth(2).waitFor()

    assert.equal(await dots.count(), 3)

    const indicator = trigger.locator('.omni-dock-effort-dots')
    const indicatorAnimation = () =>
      indicator.evaluate((node) => getComputedStyle(node).animationName)

    assert.equal(await indicatorAnimation(), 'omni-dock-indicator-enter')

    await page.emulateMedia({ reducedMotion: 'reduce' })

    assert.equal(await indicatorAnimation(), 'none')

    await page.emulateMedia({ reducedMotion: 'no-preference' })

    const slider = modelMenu.getByRole('slider', { name: '思考强度' })

    await slider.press('End')

    await dots.nth(2).and(trigger.locator('.is-current')).waitFor()

    await modelMenu.locator('[aria-label="开启 Fast 模式"]').click()

    await fastIcon.waitFor()
    assert.equal(await settingsIcon.isVisible(), false)

    for (const icon of [
      fastIcon,
      panel.locator('.model-settings-trigger .fast-icon'),
      modelMenu.locator('.model-tool .fast-icon'),
    ]) {
      const { fill, shape, accent } = await icon.evaluate((el) => {
        const style = getComputedStyle(el)
        const sample = document.createElement('span')

        sample.style.color = 'var(--control-accent)'

        el.parentElement.append(sample)
        const accent = getComputedStyle(sample).color

        sample.remove()

        return { fill: style.backgroundColor, shape: style.clipPath, accent }
      })

      assert.equal(fill, accent)

      assert.ok(shape.startsWith('polygon('))
    }

    assert.match(
      await trigger.getAttribute('aria-label'),
      new RegExp('极速模式已开启'),
    )

    await modelMenu.locator('[aria-label="关闭 Fast 模式"]').click()

    await fastIcon.waitFor({ state: 'detached' })
    assert.equal(await settingsIcon.isVisible(), true)

    await modelMenu.locator('[aria-label="开启 Fast 模式"]').click()

    await fastIcon.waitFor()

    const outside = { x: 8, y: 200 }

    assert.ok(await panel.isVisible())

    assert.ok(await modelMenu.isVisible())

    assert.ok(
      await page.evaluate(
        ({ x, y }) =>
          document.elementFromPoint(x, y)?.matches('.model-settings-dismiss'),
        outside,
      ),
    )

    await page.mouse.click(outside.x, outside.y)

    await modelMenu.waitFor({ state: 'hidden' })

    assert.equal(await panel.isVisible(), false)

    await trigger.click()

    await panel.locator('.model-settings-trigger').click()

    await modelMenu.waitFor()

    await page.keyboard.press('Escape')

    await panel.waitFor({ state: 'hidden' })

    assert.equal(
      await trigger.evaluate(
        (el) => getComputedStyle(el, '::before').animationName,
      ),
      'none',
    )

    const viewport = page.viewportSize()

    assert.ok(viewport)

    const assertFastCentered = async () => {
      const { width, height, x, y } = await fastIcon.evaluate((element) => {
        const marker = element.getBoundingClientRect()
        const icon = element
          .closest('.omni-more-trigger')
          .querySelector('.omni-dock-action-icon > .app-icon')
          .getBoundingClientRect()

        return {
          x: marker.x + marker.width / 2 - icon.x - icon.width / 2,
          y: marker.y + marker.height / 2 - icon.y - icon.height / 2,
          width: marker.width,
          height: marker.height,
        }
      })

      assert.equal(await settingsIcon.isVisible(), false)
      assert.deepEqual([width, height], [22, 22])
      assert.ok(Math.abs(x) < 0.5 && Math.abs(y) < 0.5)
    }

    await assertFastCentered()
    await page.setViewportSize({ width: 390, height: 740 })

    try {
      await assertFastCentered()

      await mkdir('.cache/omni-ui', { recursive: true })

      await page.screenshot({ path: '.cache/omni-ui/fast-narrow.png' })
    } finally {
      await page.setViewportSize(viewport)
    }
    const dotGroup = trigger.locator('.omni-dock-effort-dots')
    const dotBoxes = () =>
      Promise.all([0, 1, 2].map((index) => dots.nth(index).boundingBox()))
    const beforeHover = await dotBoxes()
    const button = await trigger.boundingBox()
    const centerY = (box) => box.y + box.height / 2
    const iconBoxes = async () =>
      trigger.locator('.app-icon, svg, .omni-dock-fast-icon').evaluateAll((icons) =>
        icons.map((icon) => {
          const { x, y, width, height } = icon.getBoundingClientRect()

          return { x, y, width, height }
        }),
      )
    const beforeIcons = await iconBoxes()
    const neighborBoxes = () =>
      trigger.evaluate((element) =>
        [element.previousElementSibling, element.nextElementSibling]
          .filter((neighbor) => neighbor?.classList.contains('omni-dock-button'))
          .map((neighbor) => {
            const { x, y, width, height } = neighbor.getBoundingClientRect()

            return { x, y, width, height }
          }),
      )
    const beforeNeighbors = await neighborBoxes()

    assert.ok(beforeIcons.length > 0)

    assert.ok(centerY(beforeHover[1]) > centerY(beforeHover[0]))

    assert.ok(Math.abs(centerY(beforeHover[0]) - centerY(beforeHover[2])) < 0.5)

    await trigger.hover()

    await trigger.evaluate(async (element) => {
      await Promise.allSettled(element.getAnimations({ subtree: true })
        .filter((animation) => animation.effect?.getTiming().iterations === 1)
        .map((animation) => animation.finished))
    })
    const hoveredButton = await trigger.boundingBox()
    const afterHover = await dotBoxes()
    const afterIcons = await iconBoxes()
    const afterNeighbors = await neighborBoxes()

    assert.ok(Math.abs(button.x - hoveredButton.x) < 0.1)

    assert.ok(Math.abs(button.y - hoveredButton.y - 4) < 0.1)

    assert.ok(Math.abs(button.width - hoveredButton.width) < 0.1)

    assert.ok(Math.abs(button.height - hoveredButton.height) < 0.1)

    assert.equal(await trigger.locator('.omni-dock-tooltip').isVisible(), true)

    assert.equal(afterIcons.length, beforeIcons.length)

    const assertFollowsLift = (before, after) => {
      assert.equal(after.length, before.length)

      for (const [index, box] of before.entries()) {
        for (const dimension of ['x', 'width', 'height']) {
          assert.ok(
            Math.abs(box[dimension] - after[index][dimension]) < 0.1,
            `${dimension} changed while lifting item ${index}`,
          )
        }

        assert.ok(Math.abs(box.y - after[index].y - 4) < 0.1)
      }
    }

    const assertUnmoved = (before, after) => {
      assert.equal(after.length, before.length)

      for (const [index, box] of before.entries()) {
        for (const dimension of ['x', 'y', 'width', 'height']) {
          assert.ok(
            Math.abs(box[dimension] - after[index][dimension]) < 0.1,
            `${dimension} changed while hovering neighbor ${index}`,
          )
        }
      }
    }

    assertFollowsLift(beforeHover, afterHover)

    assertFollowsLift(beforeIcons, afterIcons)

    assertUnmoved(beforeNeighbors, afterNeighbors)

    await trigger.click()

    await panel.locator('.model-settings-trigger').click()

    await modelMenu.getByRole('button', { name: model.name, exact: true }).click()

    await dotGroup.waitFor({ state: 'detached' })

    await fastIcon.waitFor({ state: 'detached' })

    assert.equal(await trigger.getAttribute('aria-label'), '会话设置')

    await page.keyboard.press('Escape')

    await modelMenu.waitFor({ state: 'hidden' })

    await page.keyboard.press('Escape')

    await panel.waitFor({ state: 'hidden' })
  })

  await t.test('进入全能模式时空输入框保持单行，长草稿随窗口宽度调整', async () => {
    const entryViewport = page.viewportSize()

    assert.ok(entryViewport)

    await back.click()

    await enter.click()

    await input.click()

    const emptyHeight = (await input.boundingBox()).height

    assert.ok(emptyHeight <= 35, `空输入框高度 ${emptyHeight}px`)

    await input.fill('一行文字')

    assert.equal((await input.boundingBox()).height, emptyHeight)

    await input.fill('这里有一段随窗口宽度换行的测试草稿文字')

    assert.equal((await input.boundingBox()).height, emptyHeight)

    await page.setViewportSize({ width: 320, height: 568 })

    const surface = page.locator('.single-screen-composer .composer')

    await surface.and(page.locator('.composer-multiline')).waitFor()

    await page.setViewportSize(entryViewport)

    await surface.and(page.locator('.composer-multiline')).waitFor({ state: 'hidden' })

    assert.equal((await input.boundingBox()).height, emptyHeight)

    await input.fill('')

    await input.blur()

    assert.equal((await input.boundingBox()).height, emptyHeight)
  })

  await t.test('单击临时打开会话进展，双击固定或取消固定', async () => {
    await progress.click()

    await tasks.getByText('暂无运行中的会话', { exact: true }).waitFor()

    await progress.click()

    assert.equal(await progress.getAttribute('aria-expanded'), 'true')

    assert.equal(await progress.getAttribute('aria-pressed'), 'false')

    await input.click()

    await tasks.waitFor({ state: 'hidden' })

    assert.ok(
      await input.evaluate((editor) => editor === document.activeElement),
    )

    await progress.dblclick()

    await tasks.waitFor()

    assert.equal(await progress.getAttribute('aria-pressed'), 'true')

    await directory.click()

    await selectDirectory.waitFor()

    await page.keyboard.press('Escape')

    await selectDirectory.waitFor({ state: 'hidden' })

    assert.ok(await tasks.isVisible())

    await input.click()

    assert.ok(await tasks.isVisible())

    await progress.dblclick()

    assert.equal(await progress.getAttribute('aria-pressed'), 'false')

    assert.ok(await tasks.isVisible())

    await input.click()

    await tasks.waitFor({ state: 'hidden' })
  })

  await t.test(
    '窄屏触摸可双击固定会话进展，取消后点别处收起',
    async (touchTest) => {
      const touchPage = await browser.newPage({
        viewport: { width: 390, height: 740 },
        isMobile: true,
        hasTouch: true,
      })

      touchTest.after(() => touchPage.close())

      await touchPage.goto(url.href)

      const trigger = touchPage.getByRole('button', {
        name: '会话进展',
        exact: true,
      })
      const panel = touchPage.getByRole('region', { name: '项目进展' })
      const editor = touchPage.getByRole('textbox', { name: '任务输入' })

      await editor.waitFor()

      const { x, y, width, height } = await trigger.boundingBox()
      const tapX = x + width / 2
      const tapY = y + height / 2

      await touchPage.touchscreen.tap(tapX, tapY)

      await touchPage.touchscreen.tap(tapX, tapY)

      await panel.waitFor()

      assert.equal(await trigger.getAttribute('aria-pressed'), 'true')

      await editor.tap()

      assert.ok(await panel.isVisible())

      await touchPage.touchscreen.tap(tapX, tapY)

      await touchPage.touchscreen.tap(tapX, tapY)

      assert.equal(await trigger.getAttribute('aria-pressed'), 'false')

      await editor.tap()

      await panel.waitFor({ state: 'hidden' })
    },
  )

  assert.ok(
    await attachmentButton.evaluate(
      (button) =>
        button.nextElementSibling?.getAttribute('aria-label') ===
        '查看工作目录',
    ),
  )

  const settings = dock.getByRole('button', { name: '打开设置', exact: true })

  assert.ok(
    await settings.evaluate(
      (button) =>
        button.nextElementSibling?.getAttribute('aria-label') === '收起的功能' &&
        button.nextElementSibling?.nextElementSibling?.getAttribute('aria-label') ===
          '会话设置',
    ),
  )

  await settings.click()

  await page.locator('.settings-dialog').waitFor()

  await t.test('输入层透明，输入外框和底栏跟随外观特效', async () => {
    const effects = page.getByRole('group', { name: '特效效果' })
    const choice = (name) => effects.getByRole('button', { name, exact: true })
    const glass = page.locator('.omni-glass')
    const composer = page.locator('.composer-glass')
    const editor = page.locator('.composer-input').filter({ visible: true })
    const transparent = {
      color: 'rgba(0, 0, 0, 0)',
      image: 'none',
      filter: 'none',
      shadow: 'none',
    }
    const surface = (element) => {
      const style = getComputedStyle(element)

      return {
        color: style.backgroundColor,
        image: style.backgroundImage,
        filter: style.backdropFilter,
        shadow: style.boxShadow,
      }
    }
    const transparentEditor = async () => {
      assert.deepEqual(await editor.evaluate(surface), transparent)

      const native = await editor.evaluate((element) => {
        const wrapper = document.createElement('uni-textarea')
        const inner = document.createElement('textarea')

        wrapper.className = element.className

        inner.className = 'uni-textarea-textarea'

        for (const name of element.getAttributeNames().filter((name) => name.startsWith('data-v-'))) {
          wrapper.setAttribute(name, '')
        }

        wrapper.append(inner)

        element.after(wrapper)
        const computed = [wrapper, inner].map((node) => {
          const style = getComputedStyle(node)

          return [
            style.backgroundColor,
            style.backgroundImage,
            style.backdropFilter,
            style.boxShadow,
          ]
        })

        wrapper.remove()

        return computed
      })

      assert.deepEqual(native, [Object.values(transparent), Object.values(transparent)])
    }
    const shadow = (item) =>
      item.evaluate(async (el) => {
        await Promise.allSettled(
          el.getAnimations().filter((a) => a.transitionProperty === 'box-shadow')
            .map((a) => a.finished),
        )

        return getComputedStyle(el).boxShadow
      })

    assert.equal(await choice('默认').getAttribute('aria-pressed'), 'true')

    await choice('玻璃质感').click()

    assert.equal(await glass.locator('.composer-glass').count(), 1)

    assert.equal(await glass.locator('.omni-dock-button.liquid-glass').count(), 11)

    assert.equal(await glass.locator('.omni-directory-controls .liquid-glass').count(), 3)

    assert.match(await shadow(dock), new RegExp('inset'))

    await transparentEditor()

    assert.match(await shadow(composer), new RegExp('inset'))

    await choice('柔光磨砂').press('Enter')

    assert.equal(await glass.count(), 0)

    assert.equal(await dock.locator('.liquid-glass').count(), 11)

    assert.notEqual((await dock.evaluate(surface)).image, 'none')

    await transparentEditor()

    assert.equal(await shadow(composer), 'none')

    await page.emulateMedia({ colorScheme: 'light' })

    await page.locator('.theme-light .composer-glass').waitFor({ state: 'attached' })

    assert.match(await shadow(composer), new RegExp('inset'))

    await transparentEditor()

    await page.emulateMedia({ colorScheme: 'dark' })

    await page.locator('.theme-dark .composer-glass').waitFor({ state: 'attached' })

    assert.equal(await shadow(composer), 'none')

    await choice('默认').click()

    assert.equal(await page.locator('.omni-workspace .liquid-glass').count(), 0)

    assert.notEqual((await dock.evaluate(surface)).color, transparent.color)

    await transparentEditor()
  })

  await page.keyboard.press('Escape')

  await page.locator('.settings-dialog').waitFor({ state: 'hidden' })

  await t.test('全能模式的面板、设置子控件和知识库共用背景，基础模式保持默认', async () => {
    const settingsDialog = page.locator('.settings-dialog')
    const choice = (name) =>
      settingsDialog.getByRole('group', { name: '特效效果' })
        .getByRole('button', { name, exact: true })
    const glassFilter = 'blur(16px) saturate(1.8)'
    const filter = (element) =>
      element.evaluate((node) => getComputedStyle(node).backdropFilter)
    const backgroundColor = (element) =>
      element.evaluate((node) => getComputedStyle(node).backgroundColor)
    const selectionSurface = (element) =>
      element.evaluate(async (node) => {
        await Promise.all(node.getAnimations().map(({ finished }) => finished))
        const style = getComputedStyle(node)

        return {
          color: style.backgroundColor,
          image: style.backgroundImage,
          shadow: style.boxShadow,
          border: style.borderTopWidth,
        }
      })
    const hoverColor = async (element) => {
      const before = await backgroundColor(element)

      await element.hover()

      const after = await element.evaluate(async (node) => {
        const style = getComputedStyle(node)
        const duration = style.transitionDuration

        await Promise.all(node.getAnimations().map(({ finished }) => finished))

        return { color: style.backgroundColor, duration }
      })

      assert.ok(after.duration.split(', ').includes('0.18s'))

      assert.notEqual(after.color, before)

      return after.color
    }
    const panelLayer = (panel) => panel.locator('.workspace-surface-layer').first()
    const close = () => page.keyboard.press('Escape')

    await settings.click()

    await choice('玻璃质感').click()

    assert.equal(await filter(panelLayer(settingsDialog)), glassFilter)

    const effectIndicator = settingsDialog
      .getByRole('group', { name: '特效效果' })
      .locator('.segment-indicator')
    const selectionColor = await backgroundColor(effectIndicator)
    const tabSurface = await selectionSurface(effectIndicator)

    assert.equal(tabSurface.border, '0px')

    assert.match(tabSurface.image, new RegExp('gradient'))

    assert.notEqual(await hoverColor(choice('柔光磨砂')), selectionColor)

    assert.equal(await backgroundColor(effectIndicator), selectionColor)

    assert.equal(await filter(settingsDialog.locator('.theme-color').first()), glassFilter)

    const toolsCategory = settingsDialog.locator('.settings-category[aria-label="工具"]')

    await toolsCategory.hover()

    assert.equal(await toolsCategory.evaluate((node) => getComputedStyle(node).borderRadius), '8px')

    await toolsCategory.click()

    assert.equal(await toolsCategory.getAttribute('aria-pressed'), 'true')

    assert.equal(await toolsCategory.evaluate((node) => getComputedStyle(node).borderRadius), '8px')

    for (const card of ['.embedding-settings', '.cli-updates-card']) {
      assert.equal(await filter(panelLayer(settingsDialog.locator(card))), glassFilter)
    }

    await settingsDialog.locator('.settings-category[aria-label="桌面宠物"]').click()

    await settingsDialog.getByText('上传 ZIP', { exact: true }).waitFor()

    assert.equal(await filter(settingsDialog.locator('.pet-toggle').first()), glassFilter)

    assert.equal(await filter(settingsDialog.locator('.pet-action').first()), glassFilter)

    await close()

    await settingsDialog.waitFor({ state: 'hidden' })

    for (const [trigger, panel] of [
      [directory, selectDirectory],
      [history, historyPanel],
      [dock.getByRole('button', { name: '工具', exact: true }),
        page.getByRole('dialog', { name: '工具', exact: true })],
    ]) {
      await trigger.click()

      await panel.waitFor()

      assert.equal(
        await filter(panel === selectDirectory ? panel : panelLayer(panel)),
        glassFilter,
      )

      if (panel === selectDirectory) {
        const selectedDirectory = panel.locator('.omni-menu-row[aria-pressed="true"]')
        const otherDirectory = panel.locator('.omni-menu-row[aria-pressed="false"]').first()

        await selectedDirectory.hover()

        assert.deepEqual(await selectionSurface(selectedDirectory), tabSurface)

        assert.notEqual(await hoverColor(otherDirectory), selectionColor)
      }

      if (await panel.locator('.plugin-add').count()) {
        assert.equal(
          await panel.locator('.plugin-add').evaluate((el) => getComputedStyle(el).color),
          'rgb(255, 255, 255)',
        )
      }

      await close()

      await panel.waitFor({ state: 'hidden' })
    }

    await dock.getByRole('button', { name: '模型与接入', exact: true }).click()

    const accessMenu = page.getByRole('region', { name: '模型与接入' })
    const selectedAccess = accessMenu.locator('.cli-row').filter({
      has: page.getByRole('menuitemradio', { checked: true }),
    })

    assert.deepEqual(await selectionSurface(selectedAccess), tabSurface)

    await close()

    await accessMenu.waitFor({ state: 'hidden' })

    const more = page.getByRole('region', { name: '会话设置', exact: true })

    await page.locator('.omni-more-trigger').click()

    assert.equal(await filter(panelLayer(more)), glassFilter)

    assert.equal(await panelLayer(more).evaluate((layer) => getComputedStyle(layer).zIndex), '-1')

    await more.locator('.model-settings-trigger').click()

    const modelPanel = more.locator('.model-settings-panel')

    assert.equal(await filter(panelLayer(modelPanel)), glassFilter)

    assert.deepEqual(
      await selectionSurface(modelPanel.locator('.prompt-choice[aria-pressed="true"]')),
      tabSurface,
    )

    await modelPanel.getByRole('button', { name: adjustableModel.name, exact: true }).click()

    assert.deepEqual(
      await selectionSurface(
        modelPanel.getByRole('button', { name: adjustableModel.name, exact: true }),
      ),
      tabSurface,
    )

    assert.equal(await filter(modelPanel.locator('.effort-track')), glassFilter)

    assert.equal(await filter(modelPanel.locator('.default-option').first()), glassFilter)

    await page.screenshot({ path: '.cache/omni-ui/shared-model-surface.png' })

    await modelPanel.getByRole('button', { name: model.name, exact: true }).click()

    await close()

    await modelPanel.waitFor({ state: 'hidden' })

    await close()

    await more.waitFor({ state: 'hidden' })

    await settings.click()

    await choice('柔光磨砂').click()

    await page.emulateMedia({ colorScheme: 'light' })

    await page.locator('.workspace.theme-light').waitFor()
    const lightPanel = panelLayer(settingsDialog)
    const lightFill = await lightPanel.evaluate((layer) => {
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d')

      context.fillStyle = getComputedStyle(layer).backgroundColor

      context.fillRect(0, 0, 1, 1)

      return [...context.getImageData(0, 0, 1, 1).data]
    })

    assert.ok(lightFill.every((channel) => channel > 210))

    assert.notEqual(
      await lightPanel.evaluate((el) => getComputedStyle(el).backgroundImage),
      'none',
    )

    await settingsDialog.screenshot({ path: '.cache/omni-ui/light-matte-settings.png' })

    await page.emulateMedia({ colorScheme: 'dark' })

    await page.locator('.workspace.theme-dark').waitFor()

    await close()

    await settingsDialog.waitFor({ state: 'hidden' })

    await page.locator('.omni-more-trigger').click()

    const modelTrigger = more.locator('.model-settings-trigger')
    const texture = (item) => item.evaluate((el) => getComputedStyle(el).backgroundImage)
    const beforeHover = await texture(modelTrigger)

    await modelTrigger.hover()

    assert.notEqual(beforeHover, 'none')

    assert.equal(await texture(modelTrigger), beforeHover)

    await more.screenshot({ path: '.cache/omni-ui/shared-matte-hover.png' })

    await close()

    await more.waitFor({ state: 'hidden' })

    const tools = dock.getByRole('button', { name: '工具', exact: true })
    const toolPanel = page.getByRole('dialog', { name: '测试工具', exact: true })

    await tools.click()

    await page.locator('.plugin-choice').filter({ hasText: '测试工具' }).click()

    await toolPanel.locator('.plugin-surface').waitFor()

    const toolControls = [
      toolPanel.locator('.plugin-back'),
      toolPanel.locator('.plugin-input'),
      toolPanel.locator('.plugin-editor'),
      toolPanel.locator('.datetime-part').first(),
      toolPanel.locator('.plugin-actions button, .plugin-actions uni-button'),
    ]

    for (const control of toolControls) {
      assert.equal(await filter(control), 'blur(8px) saturate(1.5)')
    }
    const toolAction = toolControls.at(-1)
    const toolTexture = await texture(toolAction)

    await toolAction.hover()

    assert.notEqual(toolTexture, 'none')

    assert.equal(await texture(toolAction), toolTexture)

    assert.equal(await filter(toolPanel.locator('textarea')), 'none')

    await toolPanel.getByRole('textbox', { name: '正文' }).fill('浏览器验收')

    assert.equal(await toolPanel.locator('textarea').inputValue(), '浏览器验收')

    await close()

    await toolPanel.waitFor({ state: 'hidden' })

    const knowledge = dock.getByRole('button', { name: '知识库', exact: true })

    await knowledge.click()

    const nav = page.getByRole('group', { name: '知识库导航' })

    for (const [tab, label] of [
      ['设置', '分段模型和智能体'],
      ['个人画像', '分析模型'],
    ]) {
      await nav.getByText(tab, { exact: true }).click()

      if (tab === '个人画像') {
        await page.getByRole('group', { name: '个人画像流程' })
          .getByText('分析', { exact: true }).click()
      }
      const picker = page.getByRole('button', { name: new RegExp('^' + label) })

      await picker.getByText('AI全栈', { exact: true }).waitFor()

      await picker.click()
      const panel = page.getByRole('dialog', { name: label, exact: true })
      const defaultAgent = panel.locator('.prompt-choice[aria-pressed="true"]')

      await defaultAgent.getByText('跟随默认', { exact: true }).waitFor()

      await close()

      await panel.waitFor({ state: 'hidden' })
    }

    await nav.getByText('首页', { exact: true }).click()
    const overviewActions = page.locator(
      '.knowledge-overview-column .knowledge-heading .knowledge-secondary',
    )

    await overviewActions.filter({ hasText: '查看全部资料' }).waitFor()

    for (const action of ['查看全部资料', '查看笔记']) {
      const button = overviewActions.filter({ hasText: action })
      const background = await backgroundColor(button)
      const before = await texture(button)

      assert.notEqual(await hoverColor(button), 'rgba(0, 0, 0, 0)')

      assert.notEqual(background, 'rgba(0, 0, 0, 0)')

      assert.notEqual(before, 'none')

      assert.equal(await texture(button), before)

      assert.ok(
        await button.evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft) >= 12),
      )
    }

    await knowledge.click()

    await settings.click()

    await choice('玻璃质感').click()

    await close()

    await settingsDialog.waitFor({ state: 'hidden' })

    await knowledge.click()

    assert.equal(await filter(nav), glassFilter)

    assert.equal(await filter(page.locator('.knowledge-search').first()), glassFilter)

    const sourcePreview = page.locator('.knowledge-preview [role="dialog"]')

    // H5 的富文本编辑器运行在支持 Array.at 的浏览器里。
    await page.evaluate(() => window.restoreArrayAt())

    await overviewActions.filter({ hasText: '查看全部资料' }).click()

    await page.locator('.knowledge-source-title').filter({ hasText: '测试资料' }).click()

    await sourcePreview.waitFor()

    assert.match(
      await sourcePreview.locator('.rich-text-body').textContent(),
      new RegExp('用于验证阅读和编辑的背景'),
      errors.join('\n'),
    )

    assert.equal(await filter(panelLayer(sourcePreview)), glassFilter)

    assert.equal(await filter(sourcePreview.locator('.rich-text-body')), 'none')

    assert.equal(await texture(sourcePreview.locator('.rich-text-body')), 'none')

    await sourcePreview.getByText('编辑资料', { exact: true }).click()

    const sourceEditor = sourcePreview.locator('.knowledge-capture-editor')
    const dateInput = sourcePreview.getByRole('button', { name: '资料日期', exact: true })
    const calendar = page.getByRole('dialog', { name: '选择日期', exact: true })

    assert.equal(await filter(panelLayer(sourceEditor)), glassFilter)

    assert.equal(await backgroundColor(sourceEditor), 'rgba(0, 0, 0, 0)')

    assert.equal(await filter(sourceEditor.locator('.rich-text-body')), 'none')

    assert.equal(await filter(sourcePreview.locator('.datetime-part')), glassFilter)

    await dateInput.click()

    await calendar.getByRole('button', { name: '2026-12-19', exact: true }).waitFor()

    assert.equal(await calendar.getByRole('button', { name: '2026-12-19', exact: true }).getAttribute('aria-pressed'), 'true')

    await page.keyboard.press('Escape')

    await calendar.waitFor({ state: 'hidden' })

    assert.ok(await sourcePreview.isVisible())

    await dateInput.click()

    await calendar.getByRole('button', { name: '2026-12-20', exact: true }).click()

    await sourcePreview.getByText('2026-12-20', { exact: true }).waitFor()

    const editViewport = page.viewportSize()
    const save = sourcePreview.getByText('保存修改', { exact: true })
    const cancel = sourcePreview.getByText('取消编辑', { exact: true })
    const editorBody = sourceEditor.locator('.rich-text-body')

    for (const width of [1100, 390]) {
      await page.setViewportSize({ width, height: 740 })

      await page.waitForFunction(
        () =>
          parseFloat(
            getComputedStyle(document.querySelector('.workspace'))
              .getPropertyValue('--viewport-height'),
          ) === innerHeight,
      )
      const { area, editorBox, metadata, saveBox, cancelBox, scrollBox } =
        await sourcePreview.evaluate(async (dialog) => {
          const body = dialog.querySelector('.app-form-dialog-body')

          body.scrollTop = 0

          await new Promise(requestAnimationFrame)
          const bounds = (selector) => dialog.querySelector(selector).getBoundingClientRect().toJSON()

          return {
            area: bounds('.app-form-dialog-body'),
            editorBox: bounds('.knowledge-capture-editor'),
            metadata: bounds('.source-edit-fields'),
            saveBox: bounds('.knowledge-capture-save'),
            cancelBox: bounds('.source-edit-footer .knowledge-capture-actions > :last-child'),
            scrollBox: bounds('.knowledge-capture-editor .rich-text-body'),
          }
        })

      assert.ok(Math.abs(saveBox.y - cancelBox.y) <= 1)

      assert.ok(saveBox.x + saveBox.width < cancelBox.x)

      assert.ok(editorBox.y + editorBox.height <= metadata.y)

      assert.ok(Math.abs(editorBox.x + editorBox.width - scrollBox.x - scrollBox.width) <= 1)

      assert.ok(
        cancelBox.y + cancelBox.height <= area.y + area.height + 1,
        JSON.stringify({ width, area, editorBox, metadata, saveBox, cancelBox }),
      )

      if (width === 1100) {
        assert.ok(Math.abs(metadata.y + metadata.height - cancelBox.y - cancelBox.height) <= 1)
      }

      await cancel.click({ trial: true })

      await sourcePreview.screenshot({ path: '.cache/omni-ui/knowledge-source-edit-' + width + '.png' })
    }

    await page.setViewportSize(editViewport)

    await sourcePreview.screenshot({ path: '.cache/omni-ui/knowledge-source-edit.png' })

    const editor = editorBody.locator('.tiptap')

    await editor.fill('正文滚动测试。'.repeat(500))

    assert.ok(await editorBody.evaluate((el) => el.scrollHeight > el.clientHeight))

    await cancel.click()

    assert.ok(!calls.some(({ action }) => action === 'knowledge.editSource'))

    await sourcePreview.getByText('编辑资料', { exact: true }).click()

    await dateInput.getByText('2026-12-19', { exact: true }).waitFor()

    await dateInput.click()

    await calendar.getByRole('button', { name: '2026-12-20', exact: true }).click()

    await editor.fill('已保存的编辑内容。')

    await save.click()

    await sourcePreview.getByText('资料已更新', { exact: true }).waitFor()
    const editRequest = calls.find(({ action }) => action === 'knowledge.editSource').request

    assert.equal(editRequest.id, 'sample-note-source')

    assert.equal(editRequest.date, '2026-12-20')

    assert.equal(editRequest.text, '## 已保存的编辑内容。')

    await sourcePreview.getByText('已保存的编辑内容。', { exact: true }).waitFor()

    await sourcePreview.locator('.app-form-dialog-heading [aria-label^="关闭"]').click()

    await sourcePreview.waitFor({ state: 'hidden' })

    await nav.getByRole('button', { name: '首页', exact: true }).click()

    await overviewActions.filter({ hasText: '查看笔记' }).click()

    assert.equal(await filter(page.getByRole('group', { name: '笔记分类' })), glassFilter)

    await page.locator('.knowledge-entry').filter({ hasText: '测试笔记' }).click()

    const preview = page.locator('.knowledge-note-dialog [role="dialog"]')
    const viewport = page.viewportSize()
    const noteEditor = preview.locator('.app-rich-text-editor')
    const noteBody = preview.locator('.app-form-dialog-body')
    const noteFooter = preview.locator('.app-form-dialog-footer')

    await noteEditor.waitFor()

    const noteSurface = panelLayer(preview)

    assert.equal(await filter(noteSurface), glassFilter)

    assert.notEqual(await texture(noteSurface), 'none')

    assert.ok(await panelLayer(noteEditor).isHidden())

    const transparent = 'rgba(0, 0, 0, 0)'

    for (const section of [
      '.app-form-dialog-heading',
      '.app-form-dialog-body',
      '.app-rich-text-editor',
      '.app-form-dialog-footer',
    ]) {
      assert.equal(await backgroundColor(preview.locator(section)), transparent)
    }

    await noteEditor.locator('.tiptap').focus()

    assert.equal(await backgroundColor(noteBody), transparent)

    const notePreview = noteFooter.getByText('预览', { exact: true })
    const segmentNote = noteFooter.getByText('模型辅助分段', { exact: true })
    const saveNote = noteFooter.getByText('保存并关闭', { exact: true })

    assert.equal(await preview.locator('.note-toolbar').count(), 0)

    await segmentNote.waitFor()

    await notePreview.click()

    assert.equal(await backgroundColor(noteBody), transparent)

    assert.equal(await filter(noteSurface), glassFilter)

    const resumeNote = noteFooter.getByText('继续编辑', { exact: true })

    await resumeNote.click()

    await noteEditor.evaluate(async (node) => {
      const dialog = node.closest('.motion-presence')

      await Promise.all(dialog.getAnimations().map(({ finished }) => finished))
    })
    const fill = await noteEditor.boundingBox()
    const body = await noteBody.boundingBox()

    assert.ok(fill && body && Math.abs(fill.x - body.x) <= 1)

    assert.ok(Math.abs(fill.width - body.width) <= 1 && fill.height >= body.height - 1)

    assert.equal(
      await noteEditor.evaluate((node) => getComputedStyle(node).paddingTop),
      '16px',
    )

    await page.setViewportSize({ width: 390, height: 740 })

    try {
      await notePreview.click()
      const [segment, resume, save] = await Promise.all(
        [segmentNote, resumeNote, saveNote].map((button) => button.boundingBox()),
      )

      assert.ok(segment && resume && save)

      assert.ok(segment.x >= 0 && save.x + save.width <= 390)

      assert.ok(
        segment.x + segment.width <= resume.x && resume.x + resume.width <= save.x,
      )

      assert.ok(
        Math.abs(segment.y - save.y) <= 1 && Math.abs(resume.y - save.y) <= 1,
      )

      await resumeNote.click()

      const group = preview.getByRole('button', { name: '选择分组', exact: true })

      await group.click()
      const options = preview.getByRole('listbox', { name: '选择分组' })
      const current = options.getByRole('option', { name: '思维模型', exact: true })

      assert.equal(await current.getAttribute('aria-selected'), 'true')

      await current.hover()

      assert.deepEqual(await selectionSurface(current), tabSurface)

      await hoverColor(options.getByRole('option', { name: '未分组', exact: true }))
      const menu = await options.boundingBox()

      assert.ok(menu && menu.x >= 0 && menu.x + menu.width <= 390)

      await close()

      await options.waitFor({ state: 'hidden' })
    } finally {
      await page.setViewportSize(viewport)
    }

    await preview.locator('.app-form-dialog-heading [aria-label^="关闭"]').click()

    await preview.waitFor({ state: 'hidden' })

    await page.evaluate(() => Reflect.deleteProperty(Array.prototype, 'at'))

    await knowledge.click()

    await back.click()

    await page.locator('.workspace-header .settings-trigger').click()

    await settingsDialog.waitFor()

    assert.equal(await filter(panelLayer(settingsDialog)), 'none')

    assert.equal(await filter(settingsDialog.locator('.theme-color').first()), 'none')

    await choice('默认').click()

    await close()

    await settingsDialog.waitFor({ state: 'hidden' })

    await enter.click()
  })

  assert.deepEqual(
    await page
      .locator('.single-screen-composer .composer')
      .evaluate((composer) => ({
        input: getComputedStyle(composer).borderRadius,
        send: getComputedStyle(composer.querySelector('.submit-button'))
          .borderRadius,
      })),
    { input: '9999px', send: '50%' },
  )

  const quota = page.locator('.omni-device .quota-trigger')
  const quotaPanel = page.locator('.omni-quota-popover.shown')

  await t.test('顶栏按窗口宽度切换设备读数，按钮常态无描边', async () => {
    const device = page.locator('.omni-device')
    const viewport = page.viewportSize()

    for (const [width, mode] of [
      [699, 'compact'],
      [700, 'medium'],
      [1100, 'expanded'],
      [390, 'compact'],
    ]) {
      await page.setViewportSize({ width, height: viewport.height })

      await page.locator('.workspace.' + mode).waitFor()

      for (const [icon, value, text] of [
        ['.battery-symbol', '.battery-percent', '61%'],
        ['.thermometer-symbol', '.temperature-value', '46°C'],
        ['.memory-symbol', '.memory-usage', '53%'],
      ]) {
        await device.locator(icon).waitFor()

        if (mode === 'compact') {
          assert.equal(await device.locator(value).count(), 0, value)
        } else {
          await device.locator(value).getByText(text, { exact: true }).waitFor()
        }
      }

      await quota.getByText('77%').waitFor()
    }

    await page.mouse.move(0, 0)

    await back.blur()

    await quota.blur()

    const strokes = await page
      .locator('.omni-header :is(.omni-back, .omni-device > *)')
      .evaluateAll((items) =>
        items.map((item) => {
          const { borderTopWidth, outlineStyle } = getComputedStyle(item)

          return [borderTopWidth, outlineStyle]
        }),
      )

    for (const stroke of strokes) {
      assert.deepEqual(stroke, ['0px', 'none'])
    }

    await page.setViewportSize(viewport)
  })

  await t.test('右上角按钮和 F11 都能切换全屏及 SVG 图标', async () => {
    const fullscreen = page.getByRole('button', { name: '全屏', exact: true })
    const exitFullscreen = page.getByRole('button', {
      name: '退出全屏',
      exact: true,
    })

    assert.equal(
      await page
        .locator('.omni-device > :last-child')
        .getAttribute('aria-label'),
      '全屏',
    )

    await fullscreen
      .locator('img[src="/static/icons/fullscreen.svg"]')
      .waitFor()

    await fullscreen.click()

    await page.waitForFunction(
      () => document.fullscreenElement === document.documentElement,
    )

    await exitFullscreen
      .locator('img[src="/static/icons/fullscreen-exit.svg"]')
      .waitFor()

    await exitFullscreen.click()

    await page.waitForFunction(() => !document.fullscreenElement)

    await page.keyboard.press('F11')

    await exitFullscreen.waitFor()

    await page.keyboard.press('F11')

    await fullscreen.waitFor()

    await fullscreen.click()

    await exitFullscreen.waitFor()

    await page.evaluate(() => document.exitFullscreen())

    await fullscreen.waitFor()
  })

  await quota.click()

  await quotaPanel.waitFor()

  await page.keyboard.press('Escape')

  await quotaPanel.waitFor({ state: 'hidden' })

  await back.click()

  assert.equal(
    await enter.evaluate((button) => getComputedStyle(button).backgroundColor),
    'rgba(0, 0, 0, 0)',
  )

  await enter.hover()

  assert.equal(
    await enter.evaluate((button) => getComputedStyle(button).backgroundColor),
    'rgba(0, 0, 0, 0)',
  )

  assert.equal(
    await enter
      .locator('.omni-mode-mark')
      .evaluate((mark) => getComputedStyle(mark).fontSize),
    '28px',
  )

  await page.reload()

  await enter.click()

  await page.reload()

  await home.waitFor()

  await page.waitForFunction(
    () => !document.querySelector('.omni-workspace textarea')?.disabled,
  )

  await input.fill('验证所选项目')

  await directoryLabel.getByText('小R工作目录', { exact: true }).waitFor()

  await directory.click()

  await selectDirectory
    .getByRole('button', { name: '项目甲', exact: true })
    .waitFor()

  assert.equal(
    await selectDirectory.getByRole('button', { pressed: true }).innerText(),
    '小R工作目录',
  )

  const directoryList = selectDirectory.locator('.omni-directory-list')

  assert.equal(await directoryList.getByRole('button').count(), 14)

  assert.ok(
    await directoryList.evaluate(
      (list) =>
        list.scrollHeight > list.clientHeight &&
        list.offsetWidth > list.clientWidth &&
        getComputedStyle(list).scrollbarWidth === 'thin',
    ),
  )

  await directoryList
    .getByRole('button', { name: '额外项目 10', exact: true })
    .scrollIntoViewIfNeeded()

  assert.ok(await directoryList.evaluate((list) => list.scrollTop > 0))

  await mkdir('.cache/omni-ui', { recursive: true })

  await selectDirectory.screenshot({
    path: '.cache/omni-ui/directory-scroll.png',
    animations: 'disabled',
  })

  await page.keyboard.press('Escape')

  assert.ok(await send.isEnabled())

  await addAttachment('选目录前添加.txt')

  await selectProject('项目乙')

  assert.equal(await input.inputValue(), '验证所选项目')
  const movedAttachment = page.locator('[aria-label="移除 选目录前添加.txt"]')

  await movedAttachment.click()

  await movedAttachment.waitFor({ state: 'detached' })

  await back.click()
  const basicInput = page.locator('.composer-wrap textarea:visible')

  assert.equal(await basicInput.inputValue(), '验证所选项目')

  await enter.click()

  assert.equal(await input.inputValue(), '验证所选项目')

  await history.click()

  await historyPanel.waitFor()

  assert.equal(
    await historyPanel
      .locator('.omni-history-project[aria-expanded="true"]')
      .count(),
    0,
  )

  await page.keyboard.press('Escape')

  await historyPanel.waitFor({ state: 'hidden' })

  await send.click()

  await page.locator('.omni-thread-heading').waitFor()

  await progress.waitFor()
  const firstSend = calls.find(({ action }) => action === 'turn.start')

  assert.equal(firstSend.request.projectId, 'beta')

  assert.equal(firstSend.request.text, '验证所选项目')

  const publishContext = (action, threadId, context) => {
    for (const socket of server.clients) {
      socket.send(
        JSON.stringify({
          version: 1,
          type: 'event',
          action,
          payload: { threadId, context },
        }),
      )
    }
  }

  await t.test('会话按钮外缘只绘制真实上下文用量', async () => {
    const button = dock.locator('.omni-more-trigger')
    const ring = button.locator('.context-ring')
    const rim = ring.locator('.context-progress')
    const update = (context) =>
      publishContext('thread.context', firstSend.request.threadId, context)

    assert.equal(await ring.count(), 0)

    update({ usedTokens: 0, contextWindow: 400 })

    await ring.waitFor()

    assert.equal(await ring.locator('circle').count(), 0)

    assert.equal(await button.getAttribute('aria-description'), '上下文用量 · 0% 已用')

    update({ usedTokens: 345, contextWindow: 400 })

    await rim.waitFor()
    const paintedFraction = await rim.evaluate((circle) =>
      1 - Number(circle.getAttribute('stroke-dashoffset')) /
        (2 * Math.PI * Number(circle.getAttribute('r'))),
    )

    assert.ok(Math.abs(paintedFraction - 345 / 400) < 1e-12)

    assert.equal(await rim.getAttribute('stroke-linecap'), 'butt')

    assert.equal(await ring.locator('circle').count(), 1)

    const rimBounds = await ring.boundingBox()
    const buttonBounds = await button.boundingBox()

    assert.ok(
      ['x', 'y', 'width', 'height'].every(
        (dimension) => Math.abs(rimBounds[dimension] - buttonBounds[dimension]) < 2,
      ),
    )

    update({ usedTokens: 400, contextWindow: 400 })

    await rim.and(ring.locator('[stroke-dashoffset="0"]')).waitFor()

    update({ usedTokens: 123 })

    await ring.waitFor({ state: 'detached' })

    assert.equal(await button.getAttribute('aria-description'), '上下文用量 · 已用 123 token')

    update()

    await button.and(dock.locator(':not([aria-description])')).waitFor()
  })

  await t.test('已发送的项目消息跟随三档特效切换', async () => {
    const bubble = page.locator('.user-message').filter({ hasText: '验证所选项目' })
    const reply = page.locator('.agent-message').filter({ hasText: '收到任务，正在处理' })
    const effects = page.getByRole('group', { name: '特效效果' })
    const material = () =>
      bubble.evaluate((el) => {
        const style = getComputedStyle(el)

        return { fill: style.backgroundImage, filter: style.backdropFilter }
      })

    await bubble.waitFor()

    assert.deepEqual(await material(), { fill: 'none', filter: 'none' })

    for (const [name, filter] of [
      ['柔光磨砂', 'blur(8px) saturate(1.5)'],
      ['玻璃质感', 'blur(16px) saturate(1.8)'],
      ['默认', 'none'],
    ]) {
      await settings.click()

      await effects.getByRole('button', { name, exact: true }).click()

      await page.keyboard.press('Escape')

      await effects.waitFor({ state: 'hidden' })
      const { fill, filter: actualFilter } = await material()

      assert.equal(actualFilter, filter)

      assert.equal(fill === 'none', name === '默认')

      assert.equal(await reply.evaluate((el) => getComputedStyle(el).backdropFilter), 'none')

      await bubble.screenshot({ path: '.cache/omni-ui/message-' + name + '.png' })
    }
  })

  await t.test('缺少 Array.at 时，运行会话反复全能基础切换不重启连接，底栏可操作', async () => {
    assert.equal(await page.evaluate(() => typeof Array.prototype.at), 'undefined')
    const before = connectionCount
    const statusReads = calls.filter(({ action }) => action === 'device.status').length

    for (let index = 0; index < 4; index++) {
      await back.click()

      await page.locator('.message-navigator').waitFor()

      await enter.click()

      await dock.waitFor()

      assert.equal(await page.locator('.message-navigator').count(), 0)

      await directory.click()

      await selectDirectory.getByText('D:\\fixture\\beta', { exact: true }).waitFor()

      await page.keyboard.press('Escape')

      await progress.click()

      await tasks.getByRole('button', { name: new RegExp('项目乙.*运行中') }).waitFor()

      await page.keyboard.press('Escape')
    }

    assert.equal(connectionCount, before)

    assert.equal(calls.filter(({ action }) => action === 'device.status').length, statusReads)

    assert.deepEqual(errors, [])
  })

  await t.test('运行中可查看当前目录、所有项目和新聊天入口', async () => {
    for (const trigger of [directory, directoryLabel]) {
      await trigger.click()

      await selectDirectory
        .getByText('D:\\fixture\\beta', { exact: true })
        .waitFor()

      await selectDirectory
        .getByRole('button', { name: '新聊天', exact: true })
        .waitFor()

      assert.equal(
        await selectDirectory.locator('.omni-directory-list button').count(),
        projects.length,
      )

      await page.keyboard.press('Escape')

      await selectDirectory.waitFor({ state: 'hidden' })
    }
  })

  await input.fill('保留这条补充草稿')

  await addAttachment('fixture-note.txt')

  await dock.getByRole('button', { name: '新对话', exact: true }).click()

  await home.waitFor()

  await directoryLabel.getByText('小R工作目录', { exact: true }).waitFor()

  await directory.click()

  await selectDirectory
    .getByRole('button', { name: '项目甲', exact: true })
    .waitFor()

  await page.keyboard.press('Escape')

  await selectDirectory.waitFor({ state: 'hidden' })

  assert.equal(await input.inputValue(), '')

  assert.ok(await send.isDisabled())

  assert.equal(
    calls.filter(({ action }) => action === 'project.chat').length,
    0,
  )

  assert.equal(
    await page
      .locator('.single-screen-composer')
      .getByText('fixture-note.txt', { exact: true })
      .count(),
    0,
  )

  await progress.click()

  await tasks.getByRole('button', { name: new RegExp('项目乙') }).click()

  await directoryLabel.getByText('项目乙', { exact: true }).waitFor()

  assert.ok(await tasks.isVisible())

  await input.click()

  await tasks.waitFor({ state: 'hidden' })

  await page.setViewportSize({ width: 1611, height: 900 })

  const queuedText = '已排队的引导'
  const betaThread = firstSend.request.threadId
  const chatViewport = page.locator('.chat-viewport:visible')
  const latestMessage = page.getByText('消息最后一行应该能完整看到', {
    exact: true,
  })
  const reply = {
    id: 'fixture-long-reply',
    type: 'agentMessage',
    text:
      '验证输入区增高时的聊天底部。\n\n'.repeat(34) +
      '消息最后一行应该能完整看到',
  }
  const betaTurn = threads.get(betaThread).turns.at(-1)

  betaTurn.items.push(reply)

  for (const socket of server.clients) {
    socket.send(
      JSON.stringify({
        version: 1,
        type: 'event',
        action: 'turn.item',
        payload: {
          threadId: betaThread,
          turnId: betaTurn.id,
          item: reply,
        },
      }),
    )
  }

  await latestMessage.waitFor()

  await chatViewport.evaluate((viewport) => {
    viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight - 100
  })

  await page.locator('.jump-latest').click()

  await t.test('网页在底部时完整显示新到的执行过程', async () => {
    const activity = {
      id: 'fixture-running-command',
      type: 'commandExecution',
      text: Array(8).fill('等待测试命令输出').join('\n'),
      command: 'npm test',
      status: 'inProgress',
    }

    betaTurn.items.push(activity)

    for (const socket of server.clients) {
      socket.send(
        JSON.stringify({
          version: 1,
          type: 'event',
          action: 'turn.item',
          payload: { threadId: betaThread, turnId: betaTurn.id, item: activity },
        }),
      )
    }
    const activityToggle = page.locator('.activity-group [aria-expanded]').last()

    await activityToggle.waitFor()

    await page.waitForFunction(
      () => {
        const viewport = document.querySelector('.chat-viewport')

        return (
          viewport &&
          viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <=
            2
        )
      },
      undefined,
      { timeout: 3000 },
    )
    const viewportBox = await chatViewport.boundingBox()
    const activityBox = await activityToggle.boundingBox()

    assert.ok(activityBox.y >= viewportBox.y)

    assert.ok(
      activityBox.y + activityBox.height <= viewportBox.y + viewportBox.height + 1,
    )

    const hiddenJump = page.locator('.jump-latest[aria-hidden="true"]')

    await hiddenJump.waitFor({ state: 'attached', timeout: 3000 })

    await hiddenJump.waitFor({ state: 'hidden', timeout: 3000 })

    assert.equal(
      await hiddenJump.evaluate((element) => getComputedStyle(element).borderLeftWidth),
      '0px',
    )

    await page.screenshot({ path: '.cache/omni-ui/running-activity-1611.png' })

    const beforeExpand = await chatViewport.evaluate(
      (viewport) => viewport.scrollTop,
    )

    await activityToggle.click()

    await page.locator('.activity-group .activity-output').last().waitFor()

    await page.locator('.jump-latest[aria-hidden="false"]').waitFor()

    assert.equal(
      await chatViewport.evaluate((viewport) => viewport.scrollTop),
      beforeExpand,
    )

    await activityToggle.click()

    await hiddenJump.waitFor({ state: 'attached' })

    await hiddenJump.waitFor({ state: 'hidden' })
  })

  for (const socket of server.clients) {
    socket.send(
      JSON.stringify({
        version: 1,
        type: 'event',
        action: 'promptQueue.updated',
        payload: {
          threadId: betaThread,
          revision: 1,
          acceptedIds: [
            'fixture-guidance-1',
            'fixture-guidance-2',
            'fixture-guidance-3',
          ],
          entries: [queuedText, '第二条引导', '第三条引导'].map((text, index) => ({
            id: 'fixture-guidance-' + (index + 1),
            projectId: 'beta',
            threadId: betaThread,
            text,
            attachments: [],
            status: 'pending',
            error: '',
          })),
        },
      }),
    )
  }

  const queue = page.locator('.single-screen-composer .prompt-queue')
  const changes = page.locator('.changes-pill')
  const jump = page.locator('.jump-latest')

  await queue.getByText(queuedText, { exact: true }).waitFor()

  await t.test('引导列表复用输入框的三档背景，切换时保留排队内容', async () => {
    const layer = queue.locator('.workspace-surface-layer')
    const effects = page.getByRole('group', { name: '特效效果' })
    const guidance = queue.getByText(queuedText, { exact: true })

    for (const [name, filter] of [
      ['柔光磨砂', 'blur(8px) saturate(1.5)'],
      ['玻璃质感', 'blur(16px) saturate(1.8)'],
      ['默认', 'none'],
    ]) {
      await settings.click()

      await effects.getByRole('button', { name, exact: true }).click()

      await page.keyboard.press('Escape')

      await effects.waitFor({ state: 'hidden' })

      assert.equal(
        await layer.evaluate((element) => getComputedStyle(element).backdropFilter),
        filter,
      )

      const borderColor = await queue.evaluate(
        (element) => getComputedStyle(element).borderTopColor,
      )

      if (filter === 'none') {
        assert.notEqual(borderColor, 'rgba(0, 0, 0, 0)')
      } else {
        assert.equal(borderColor, 'rgba(0, 0, 0, 0)')

        assert.deepEqual(await layer.boundingBox(), await queue.boundingBox())
      }

      assert.equal(await queue.locator('.queue-entry').count(), 3)

      await guidance.click({ trial: true })
    }
  })

  await changes.waitFor()

  await chatViewport.evaluate((viewport) => {
    if (
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > 2
    ) {
      throw new Error('排队区展开后离开了聊天底部')
    }
  })
  const imagePicker = page.waitForEvent('filechooser')

  await attachmentButton.click()

  await (
    await imagePicker
  ).setFiles({
    name: '引导截图.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jg0YAAAAASUVORK5CYII=',
      'base64',
    ),
  })

  const preview = page.locator('[aria-label="预览 引导截图.png"]')
  const firstCard = page
    .locator('.single-screen-attachments .attachment-card')
    .first()

  await preview.waitFor()

  await chatViewport.evaluate((viewport) => {
    if (
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > 2
    ) {
      throw new Error('附件出现后离开了聊天底部')
    }
  })

  for (const [width, height] of [
    [1823, 1054],
    [1024, 640],
    [390, 640],
  ]) {
    await page.setViewportSize({ width, height })
    const thumbnail = await preview.boundingBox()
    const firstAttachment = await firstCard.boundingBox()
    const queueBox = await queue.boundingBox()

    assert.ok(thumbnail.y + thumbnail.height <= queueBox.y)

    assert.ok(
      Math.abs(firstAttachment.x - queueBox.x) <= 1,
      JSON.stringify({ width, firstAttachment, queueBox }),
    )

    await chatViewport.evaluate((viewport) => {
      viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight - 100
    })

    await jump.and(page.locator('[aria-hidden="false"]')).waitFor()
    const viewportBox = await chatViewport.boundingBox()
    const changesBox = await changes.boundingBox()
    const jumpBox = await jump.boundingBox()
    const composerBox = await page
      .locator('.single-screen-composer:visible')
      .boundingBox()

    assert.ok(viewportBox.y + viewportBox.height > composerBox.y)

    assert.ok(changesBox.y + changesBox.height <= composerBox.y + 1)

    assert.ok(jumpBox.y + jumpBox.height <= composerBox.y + 1)

    const contentPadding = await chatViewport
      .locator('.chat-content')
      .evaluate((element) =>
        parseFloat(getComputedStyle(element).paddingBottom),
      )

    assert.ok(
      viewportBox.y + viewportBox.height - contentPadding <=
        Math.min(changesBox.y, jumpBox.y) + 1,
    )

    await chatViewport.evaluate(async (viewport) => {
      const scrolled = new Promise((resolve) =>
        viewport.addEventListener('scroll', resolve, { once: true }),
      )

      viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight - 24

      await scrolled
    })

    await jump.click()

    await jump.and(page.locator('[aria-hidden="true"]')).waitFor({ state: 'attached' })
    const latestBox = await latestMessage.boundingBox()

    assert.ok(
      latestBox.y >= viewportBox.y - 1,
      JSON.stringify({ width, latestBox, viewportBox }),
    )

    assert.ok(
      latestBox.y + latestBox.height <= Math.min(changesBox.y, jumpBox.y) + 1,
    )

    await page.screenshot({
      path: '.cache/omni-ui/chat-bottom-' + width + '.png',
    })

    await page.locator('.single-screen-composer').screenshot({
      path: '.cache/omni-ui/guidance-attachments-' + width + '.png',
    })
  }

  await changes.click()
  const changesDialog = page.getByRole('dialog', { name: '本轮文件变更' })

  await changesDialog.locator('[aria-label="查看 example.txt 的变更"]').click()

  await changesDialog.getByText('+新内容', { exact: false }).waitFor()

  await page.mouse.click(16, 100)

  await changesDialog.waitFor({ state: 'hidden' })

  await preview.click()
  const closePreview = page.locator('[aria-label="关闭图片预览"]')

  await closePreview.click()

  await page.locator('[aria-label="移除 引导截图.png"]').click()

  await preview.waitFor({ state: 'detached' })

  await queue.getByText(queuedText, { exact: true }).waitFor()

  await page.setViewportSize({ width: 1024, height: 640 })

  const readingTop = await chatViewport.evaluate((viewport) => {
    viewport.scrollTop = 40

    return viewport.scrollTop
  })

  const readingHeight = await chatViewport.evaluate(
    (viewport) => viewport.clientHeight,
  )
  const readingPadding = await chatViewport
    .locator('.chat-content')
    .evaluate((element) => parseFloat(getComputedStyle(element).paddingBottom))

  await jump.and(page.locator('[aria-hidden="false"]')).waitFor()
  const delta = '\n\n继续输出时保留历史阅读位置'

  reply.text += delta

  for (const socket of server.clients) {
    socket.send(
      JSON.stringify({
        version: 1,
        type: 'event',
        action: 'turn.delta',
        payload: {
          threadId: betaThread,
          turnId: betaTurn.id,
          itemId: reply.id,
          delta,
        },
      }),
    )
  }

  await page.getByText(delta.trim(), { exact: true }).waitFor()

  assert.equal(
    await chatViewport.evaluate((viewport) => viewport.scrollTop),
    readingTop,
  )

  await input.fill('写到一半的草稿\n'.repeat(6))

  await page.waitForFunction(
    (padding) => {
      const content = document.querySelector('.chat-viewport .chat-content')

      return (
        content && parseFloat(getComputedStyle(content).paddingBottom) > padding
      )
    },
    readingPadding,
  )

  assert.equal(
    await chatViewport.evaluate((viewport) => viewport.clientHeight),
    readingHeight,
  )

  assert.equal(
    await chatViewport.evaluate((viewport) => viewport.scrollTop),
    readingTop,
  )

  await input.fill('保留这条补充草稿')

  await dock.getByRole('button', { name: '新对话', exact: true }).click()

  await selectProject(longProjectName)

  await input.fill('另一个项目任务')

  await send.click()

  await page.locator('.omni-thread-heading').waitFor()

  await progress.click()

  await tasks.getByText(longProjectName, { exact: true }).waitFor()
  const animatedProgress = page.locator('.omni-progress-panel')

  await page.locator('.omni-progress-panel.shown').waitFor()

  assert.match(
    await animatedProgress.evaluate(
      (panel) => getComputedStyle(panel).transitionProperty,
    ),
    new RegExp('transform'),
  )

  assert.equal(await tasks.locator('[aria-current="true"]').count(), 1)

  assert.equal(await tasks.locator('.omni-task').count(), 2)

  const taskOrder = await tasks.locator('.omni-task-name').allTextContents()

  const currentTask = tasks.locator('[aria-current="true"]')

  await currentTask.getByText('收到任务，正在处理', { exact: true }).waitFor()

  const title = currentTask.locator('.omni-task-name')
  const status = currentTask.getByText('运行中', { exact: true })
  const shortNameStatus = tasks
    .getByRole('button', { name: new RegExp('项目乙.*运行中') })
    .getByText('运行中', { exact: true })

  assert.equal(await title.getAttribute('title'), longProjectName)

  for (const width of [1024, 390]) {
    await page.setViewportSize({ width, height: 640 })

    await tasks.evaluate(async (panel) => {
      await new Promise((resolve) => requestAnimationFrame(resolve))

      await Promise.all(
        panel.getAnimations({ subtree: true })
          .filter((animation) => Number.isFinite(animation.effect.getComputedTiming().endTime))
          .map((animation) => animation.finished.catch(() => {})),
      )
    })

    assert.ok(
      await title.evaluate(
        (name) =>
          name.scrollWidth > name.clientWidth &&
          getComputedStyle(name).textOverflow === 'ellipsis',
      ),
    )

    const [titleBox, statusBox, shortNameBox, taskBox] = await Promise.all([
      title.boundingBox(),
      status.boundingBox(),
      shortNameStatus.boundingBox(),
      currentTask.boundingBox(),
    ])

    assert.ok(titleBox.x + titleBox.width <= statusBox.x)

    assert.ok(statusBox.x + statusBox.width <= taskBox.x + taskBox.width)

    assert.ok(
      Math.abs(titleBox.y + titleBox.height / 2 - statusBox.y - statusBox.height / 2) <= 2,
      JSON.stringify({ width, titleBox, statusBox }),
    )

    assert.ok(Math.abs(statusBox.x - shortNameBox.x) <= 1)

    await tasks.screenshot({
      path: '.cache/omni-ui/project-progress-' + width + '.png',
    })
  }

  await page.setViewportSize({ width: 1024, height: 640 })

  const progressTime = Date.now()
  const progressMessage = {
    threadId: firstSend.request.threadId,
    projectId: 'beta',
    title: '核对项目乙',
    text: '后台会话正在核对测试结果，检查桌面窗口和窄屏上的项目进展。',
    updatedAt: progressTime,
  }
  const betaTask = tasks.getByRole('button', {
    name: new RegExp('项目乙.*运行中'),
  })

  await betaTask.evaluate((card) => {
    const initial = card.getBoundingClientRect().height

    card.addEventListener('transitionend', (event) => {
      if (event.propertyName === 'height') {
        card.dataset.heightGrew = String(
          card.getBoundingClientRect().height > initial,
        )
      }
    })
  })

  for (const socket of server.clients) {
    for (const payload of [
      progressMessage,
      { ...progressMessage, text: '较早的后台进展', updatedAt: progressTime - 1 },
    ]) {
      socket.send(JSON.stringify({ version: 1, type: 'event', action: 'thread.progress', payload }))
    }
  }

  await betaTask.locator('.loading-orbit').waitFor()

  await betaTask.getByText('核对项目乙', { exact: true }).waitFor()

  await betaTask.getByText(progressMessage.text, { exact: true }).waitFor()

  await tasks.locator('[data-height-grew="true"]').waitFor()

  assert.deepEqual(
    await tasks.locator('.omni-task-name').allTextContents(),
    taskOrder,
  )

  const previewStyle = await betaTask.locator('.omni-task-preview').evaluate(
    (preview) => ({
      gap: getComputedStyle(preview).rowGap,
      colors: [...preview.children].map((child) => getComputedStyle(child).color),
      sizes: [...preview.children].map((child) => getComputedStyle(child).fontSize),
    }),
  )

  assert.equal(previewStyle.gap, '4px')

  assert.notEqual(previewStyle.colors[0], previewStyle.colors[1])

  assert.deepEqual(previewStyle.sizes, ['12px', '10px'])

  assert.equal(await tasks.getByText('较早的后台进展', { exact: true }).count(), 0)

  assert.equal(await currentTask.getByText(progressMessage.text, { exact: true }).count(), 0)

  await page.keyboard.press('Escape')

  await tasks.waitFor({ state: 'hidden' })

  await animatedProgress.waitFor({ state: 'detached' })

  await progress.click()

  const previousTask = tasks.getByRole('button', {
    name: new RegExp(longProjectName),
  })
  const read = Promise.withResolvers()
  const cards = tasks.locator('.omni-task')
  const cardBackgrounds = () =>
    cards.evaluateAll((rows) =>
      rows.map((row) => [
        getComputedStyle(row).backgroundColor,
        getComputedStyle(row).backgroundImage,
        getComputedStyle(row, '::before').opacity,
      ]),
    )

  await page.mouse.move(0, 0)
  const restingBackgrounds = await cardBackgrounds()

  await betaTask.hover()

  await page.waitForFunction(() => {
    const hovered = document.querySelector('.omni-task:hover')

    return hovered && getComputedStyle(hovered, '::before').opacity === '1'
  })
  const hoveredBackgrounds = await cardBackgrounds()

  assert.notDeepEqual(hoveredBackgrounds, restingBackgrounds)

  pendingThreadRead = { id: firstSend.request.threadId, promise: read.promise }

  try {
    await betaTask.click()

    await betaTask.and(tasks.locator('[aria-disabled="true"]')).waitFor()

    assert.equal(await previousTask.getAttribute('aria-current'), 'true')

    assert.deepEqual(await cardBackgrounds(), hoveredBackgrounds)

    await page.mouse.move(0, 0)

    await page.waitForFunction(() =>
      [...document.querySelectorAll('.omni-task')].every(
        (row) => getComputedStyle(row, '::before').opacity === '0',
      ),
    )

    assert.deepEqual(await cardBackgrounds(), restingBackgrounds)
  } finally {
    pendingThreadRead = undefined

    read.resolve()
  }

  await betaTask.and(tasks.locator('[aria-current="true"]')).waitFor()

  await betaTask.hover()

  const selectedCard = await betaTask.evaluate((row) => {
    const style = getComputedStyle(row)

    return {
      selection: row.classList.contains('workspace-selection-surface'),
      border: style.borderTopWidth,
      highlight: getComputedStyle(row, '::before').opacity,
    }
  })

  assert.equal(selectedCard.selection, true)

  assert.equal(selectedCard.border, '0px')

  assert.equal(selectedCard.highlight, '0')

  assert.deepEqual(
    await tasks.locator('.omni-task-name').allTextContents(),
    taskOrder,
  )

  assert.ok(await tasks.isVisible())

  await input.click()

  await tasks.waitFor({ state: 'hidden' })

  await page.waitForFunction(
    () =>
      document.querySelector('.omni-workspace textarea')?.value ===
      '保留这条补充草稿',
  )

  await page
    .locator('.single-screen-composer')
    .getByText('fixture-note.txt', { exact: true })
    .waitFor()

  await history.click()

  const gammaHistory = historyPanel
    .locator('.omni-history-group')
    .filter({
      has: page.getByRole('button', { name: longProjectName, exact: true }),
    })
  const betaHistory = historyPanel
    .locator('.omni-history-group')
    .filter({ has: page.getByRole('button', { name: '项目乙', exact: true }) })
  const gammaDirectory = gammaHistory.locator('.omni-history-project')
  const betaDirectory = betaHistory.locator('.omni-history-project')

  await gammaHistory.getByRole('button', { name: taskTitle }).waitFor()

  await betaHistory.getByRole('button', { name: taskTitle }).waitFor()

  assert.equal(await betaDirectory.getAttribute('aria-current'), 'true')

  assert.deepEqual(
    await betaDirectory.evaluate((node) => ({
      selection: node.classList.contains('workspace-selection-surface'),
      border: getComputedStyle(node).borderTopWidth,
    })),
    { selection: true, border: '0px' },
  )

  assert.equal(await gammaDirectory.getAttribute('aria-expanded'), 'true')

  assert.equal(await betaDirectory.getAttribute('aria-expanded'), 'true')

  assert.equal(
    await historyPanel
      .getByRole('button', { name: '项目甲', exact: true })
      .getAttribute('aria-expanded'),
    'false',
  )

  await betaDirectory.click()

  assert.equal(await betaDirectory.getAttribute('aria-expanded'), 'false')

  assert.equal(await gammaDirectory.getAttribute('aria-expanded'), 'true')

  await gammaHistory.getByRole('button', { name: taskTitle }).click()

  await historyPanel.waitFor({ state: 'hidden' })

  await directoryLabel.getByText(longProjectName, { exact: true }).waitFor()

  assert.ok(
    calls.some(
      ({ action, request }) =>
        ['thread.resume', 'thread.read'].includes(action) &&
        request?.projectId === 'gamma',
    ),
  )

  await history.click()

  await betaHistory.getByRole('button', { name: taskTitle }).click()

  await historyPanel.waitFor({ state: 'hidden' })

  await page.getByText('fixture-note.txt', { exact: true }).waitFor()

  assert.ok(
    calls.some(
      ({ action, request }) =>
        ['thread.resume', 'thread.read'].includes(action) &&
        request.threadId === firstSend.request.threadId,
    ),
  )

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1024, height: 640 },
    { width: 390, height: 740 },
    { width: 320, height: 568 },
  ]) {
    for (const scheme of ['dark', 'light']) {
      await page.setViewportSize(viewport)

      await page.emulateMedia({ colorScheme: scheme })

      await page.locator('.workspace.theme-' + scheme).waitFor()

      const composerBeforeProgress = await page
        .locator('.single-screen-composer .composer')
        .boundingBox()

      await progress.click()

      await page.locator('.omni-progress-panel.shown').waitFor()

      await page.waitForFunction(() => {
        const panel = document.querySelector('.omni-progress-panel')

        return panel && panel.getBoundingClientRect().left === 8
      })

      assert.deepEqual(
        await page.locator('.single-screen-composer .composer').boundingBox(),
        composerBeforeProgress,
      )
      const layout = await page.evaluate(() => {
        const rail = document
          .querySelector('.omni-dock-rail')
          .getBoundingClientRect()
        const input = document
          .querySelector('.single-screen-composer .composer')
          .getBoundingClientRect()
        const editor = document
          .querySelector('.single-screen-composer textarea')
          .getBoundingClientRect()
        const send = document
          .querySelector('.single-screen-composer .submit-button')
          .getBoundingClientRect()
        const tasks = document
          .querySelector('.omni-progress-panel')
          .getBoundingClientRect()
        const header = [
          ...document.querySelectorAll(
            '.omni-header-actions .omni-header-button, .omni-device > *',
          ),
        ].map((item) => item.getBoundingClientRect().toJSON())
        const attachment = document
          .querySelector('.single-screen-composer .attachment-strip')
          .getBoundingClientRect()

        return {
          width: document.documentElement.scrollWidth,
          rail: rail.toJSON(),
          input: input.toJSON(),
          editor: editor.toJSON(),
          send: send.toJSON(),
          tasks: tasks.toJSON(),
          attachment: attachment.toJSON(),
          header,
        }
      })

      assert.equal(layout.width, viewport.width)

      for (const rect of [
        layout.rail,
        layout.input,
        layout.tasks,
        layout.attachment,
        ...layout.header,
      ]) {
        assert.ok(
          rect.left >= 0 && rect.right <= viewport.width + 1,
          JSON.stringify(rect),
        )

        assert.ok(
          rect.top >= 0 && rect.bottom <= viewport.height + 1,
          JSON.stringify(rect),
        )
      }

      assert.ok(layout.input.bottom <= layout.rail.top)

      assert.equal(layout.tasks.left, 8)

      assert.equal(
        await tasks.evaluate(
          (panel) => getComputedStyle(panel).borderLeftWidth,
        ),
        '0px',
      )

      assert.ok(layout.attachment.bottom <= layout.input.top)

      assert.ok(layout.input.width <= layout.rail.width + 1)

      assert.ok(layout.editor.right <= layout.send.left)

      assert.ok(
        layout.tasks.right <= layout.input.left ||
          layout.tasks.bottom <= layout.input.top,
      )

      assert.ok(
        layout.editor.top < layout.send.bottom &&
          layout.send.top < layout.editor.bottom,
      )

      await page.screenshot({
        path: '.cache/omni-ui/' + viewport.width + '-' + scheme + '.png',
      })

      await page.keyboard.press('Escape')

      await tasks.waitFor({ state: 'hidden' })
    }
  }

  await back.click()

  assert.equal(await basicInput.inputValue(), '保留这条补充草稿')

  await page.locator('.workspace-header .settings-trigger').click()

  await page.locator('.settings-dialog').waitFor()

  await page.keyboard.press('Escape')

  await page.locator('.settings-dialog').waitFor({ state: 'hidden' })

  await enter.click()

  await dock.getByRole('button', { name: '工具', exact: true }).click()

  await page.locator('.plugin-panel').waitFor()

  await page.keyboard.press('Escape')

  await page.locator('.plugin-panel').waitFor({ state: 'hidden' })

  const composerSurface = page.locator('.single-screen-composer .composer')
  const beforeMore = await composerSurface.boundingBox()
  const more = page.getByRole('region', { name: '会话设置', exact: true })
  const moreButton = dock.getByRole('button', { name: '会话设置', exact: true })

  await moreButton.focus()

  await page.keyboard.press('Enter')

  await more.locator('.model-settings').waitFor()

  const afterMore = await composerSurface.boundingBox()
  const moreBox = await more.boundingBox()
  const dockBox = await dock.boundingBox()

  assert.deepEqual(
    afterMore,
    beforeMore,
    '更多选项展开时输入框的位置和大小保持一致',
  )

  assert.ok(moreBox.y + moreBox.height <= dockBox.y, '更多面板位于底栏上方')

  assert.ok(dockBox.y - moreBox.y - moreBox.height <= 12, '更多面板贴近底栏')

  assert.equal(
    await composerSurface
      .locator('.submit-button')
      .getAttribute('data-tooltip'),
    '',
  )

  await page.keyboard.press('Escape')

  await more.waitFor({ state: 'hidden' })

  const models = dock.getByRole('button', { name: '模型与接入', exact: true })
  const modelMenu = page.getByRole('region', { name: '模型与接入' })

  await models.click()

  await modelMenu.getByText('准备中', { exact: true }).waitFor()

  await modelMenu.getByText('登录中', { exact: true }).waitFor()

  await modelMenu.getByText('暂不可用', { exact: true }).waitFor()

  await modelMenu.getByText('需登录', { exact: true }).waitFor()

  await modelMenu
    .getByRole('menuitemradio', { name: new RegExp('Codex2.*正在执行') })
    .locator('.cli-running')
    .waitFor()

  assert.equal(
    await modelMenu
      .getByRole('menuitemradio', { checked: true })
      .locator('img')
      .first()
      .getAttribute('src'),
    '/static/icons/codex1.svg',
  )

  assert.equal(
    await modelMenu
      .getByRole('menuitemradio', { name: new RegExp('本地测试模型') })
      .getByText('需登录')
      .count(),
    0,
  )

  assert.ok(
    await modelMenu
      .getByRole('menuitem', { name: '退出 Codex2 登录' })
      .isDisabled(),
  )

  await page.screenshot({ path: '.cache/omni-ui/access-states.png' })

  await page.keyboard.press('Escape')

  await modelMenu.waitFor({ state: 'hidden' })

  for (const [entry, name] of [
    ['API 接入管理', 'API接入管理'],
    ['本地模型管理', '本地模型管理'],
  ]) {
    await models.click()

    await modelMenu.getByRole('menuitem', { name: entry, exact: true }).click()
    const dialog = page.getByRole('dialog', { name, exact: true })

    await dialog.waitFor()

    await page.keyboard.press('Escape')

    await dialog.waitFor({ state: 'hidden' })
  }

  await dock.getByRole('button', { name: '语音', exact: true }).click()
  const speech = page.getByRole('dialog', { name: '配置语音识别' })

  await speech.waitFor()

  await page.keyboard.press('Escape')

  await speech.waitFor({ state: 'hidden' })

  responses['speech.configuration'] = {
    configured: true,
    appId: '1',
    secretIdConfigured: true,
    secretKeyConfigured: true,
  }

  await page.context().grantPermissions(['microphone'], { origin })

  let speechSocket

  await page.routeWebSocket('wss://asr.cloud.tencent.com/**', (socket) => {
    speechSocket = socket

    socket.send(JSON.stringify({ code: 0 }))

    socket.onMessage((data) => {
      if (data === JSON.stringify({ type: 'end' })) {
        socket.send(
          JSON.stringify({
            code: 0,
            final: 1,
            result: { index: 0, voice_text_str: '语音验收' },
          }),
        )
      }
    })
  })

  await page.reload()

  await home.waitFor()

  await directoryLabel.getByText('小R工作目录', { exact: true }).waitFor()
  const microphone = dock.getByRole('button', { name: '语音', exact: true })
  const listening = page.locator('.speech-status')
  const speechInput = page.locator('.single-screen-composer .composer-surface')
  const longTranscript = '识别文字换行时应立即调整语音输入框的圆角。'.repeat(5)

  await microphone.click()

  await listening.getByText('正在聆听', { exact: true }).waitFor()

  for (const [width, height, scheme] of [
    [320, 568, 'light'],
    [1024, 640, 'dark'],
  ]) {
    await page.setViewportSize({ width, height })

    await page.emulateMedia({ colorScheme: scheme })

    await page.locator('.workspace.theme-' + scheme).waitFor()

    speechSocket.send(
      JSON.stringify({
        code: 0,
        result: { index: 0, voice_text_str: '短句预览' },
      }),
    )

    await listening.getByText('短句预览', { exact: true }).waitFor()

    await page
      .locator('.composer-speech-active:not(.composer-multiline)')
      .waitFor()
    const singleLineHeight = (await listening.boundingBox()).height
    const singleLineRadius = await speechInput.evaluate((element) =>
      parseFloat(getComputedStyle(element).borderTopLeftRadius),
    )

    speechSocket.send(
      JSON.stringify({
        code: 0,
        result: { index: 0, voice_text_str: longTranscript },
      }),
    )

    await listening.getByText(longTranscript, { exact: true }).waitFor()

    assert.ok((await listening.boundingBox()).height > singleLineHeight)

    await page.locator('.composer-speech-active.composer-multiline').waitFor()
    const appearance = await speechInput.evaluate((element) => {
      const style = getComputedStyle(element)

      return {
        radius: parseFloat(style.borderTopLeftRadius),
        border: style.borderTopWidth,
        shadow: style.boxShadow,
      }
    })

    assert.ok(appearance.radius > 0 && appearance.radius < singleLineRadius)

    assert.equal(appearance.border, '0px')

    assert.equal(appearance.shadow, 'none')

    assert.equal(await speechInput.locator('.composer-glow').count(), 0)

    const speechBox = await listening.boundingBox()
    const inputBox = await speechInput.boundingBox()

    assert.ok(speechBox.y >= inputBox.y)

    assert.ok(speechBox.y + speechBox.height <= inputBox.y + inputBox.height)

    assert.ok(speechBox.x >= 0 && speechBox.x + speechBox.width <= width)

    await page.screenshot({
      animations: 'disabled',
      path: '.cache/omni-ui/' + width + '-' + scheme + '-listening.png',
    })
  }

  await microphone.click()

  await listening.waitFor({ state: 'detached' })

  assert.equal(await input.inputValue(), '语音验收')

  defaultDirectoryUnavailable = true

  await send.click()

  await page.getByText('无法打开小R工作目录，请重试', { exact: true }).waitFor()

  assert.equal(await input.inputValue(), '语音验收')

  await page.locator('.message-toast [aria-label="关闭提示"]').click()

  defaultDirectoryUnavailable = false

  await send.click()

  await page.locator('.omni-thread-heading').waitFor()

  assert.ok(
    calls.some(
      ({ action, request }) =>
        action === 'project.chat' &&
        request?.projectId === 'assistant-workspace',
    ),
  )

  assert.ok(
    calls.some(
      ({ action, request }) =>
        action === 'turn.start' &&
        request?.projectId === 'assistant-workspace' &&
        request.text === '语音验收',
    ),
  )

  for (const [width, height, scheme] of [
    [1024, 640, 'dark'],
    [320, 568, 'light'],
  ]) {
    await page.setViewportSize({ width, height })

    await page.emulateMedia({ colorScheme: scheme })

    await page.locator('.workspace.theme-' + scheme).waitFor()

    await history.click()

    const projectRow = historyPanel.getByRole('button', {
      name: '小R工作目录',
      exact: true,
    })
    const workspaceHistory = historyPanel
      .locator('.omni-history-group')
      .filter({
        has: page.getByRole('button', { name: '小R工作目录', exact: true }),
      })
    const accessibleRows = workspaceHistory
      .getByRole('button')
      .and(page.locator('.omni-history-thread'))

    await workspaceHistory.getByRole('button', { name: taskTitle }).waitFor()

    assert.equal(await projectRow.getAttribute('aria-expanded'), 'true')

    const selectedTask = workspaceHistory.locator(
      '.omni-history-threads [aria-current="true"]',
    )

    assert.equal(await selectedTask.locator('.app-icon').count(), 0)

    assert.ok(
      await selectedTask.evaluate((row) => {
        const spinner = row.querySelector('.omni-history-status .loading-orbit')
        const label = spinner?.nextElementSibling

        if (!label || label.textContent.trim() !== '运行中') {
          return false
        }

        const titleBounds = row.querySelector('.ellipsis').getBoundingClientRect()
        const spinnerBounds = spinner.getBoundingClientRect()
        const labelBounds = label.getBoundingClientRect()

        return (
          titleBounds.right <= spinnerBounds.left &&
          spinnerBounds.right <= labelBounds.left
        )
      }),
    )

    await accessibleRows.nth(4).waitFor()

    assert.equal(await accessibleRows.count(), 5)

    await projectRow.hover()

    assert.equal(
      await projectRow.evaluate((row) => getComputedStyle(row).borderRadius),
      '8px',
    )

    assert.deepEqual(
      await projectRow.evaluate((row) => ({
        text: getComputedStyle(row).fontSize,
        icon: getComputedStyle(row.firstElementChild).width,
      })),
      { text: '14px', icon: '17px' },
    )

    assert.deepEqual(
      await directoryLabel.evaluate((row) => ({
        text: getComputedStyle(row).fontSize,
        icon: getComputedStyle(row.firstElementChild).width,
      })),
      { text: '13px', icon: '17px' },
    )

    assert.match(
      await historyPanel
        .locator('.omni-history-reveal.is-expanded')
        .first()
        .evaluate((content) => getComputedStyle(content).transitionProperty),
      new RegExp('grid-template-rows'),
    )

    await workspaceHistory.getByRole('button', { name: '展开显示' }).click()

    await workspaceHistory
      .getByRole('button', { name: '小R历史会话 7', exact: true })
      .waitFor()

    assert.equal(await accessibleRows.count(), 8)

    await workspaceHistory.getByRole('button', { name: '收起显示' }).click()

    assert.equal(await accessibleRows.count(), 5)

    await page.waitForFunction(() => {
      const panel = document.querySelector('.omni-history')

      return (
        panel &&
        Math.abs(panel.getBoundingClientRect().right - (innerWidth - 8)) < 1
      )
    })

    const bounds = await historyPanel.boundingBox()

    assert.ok(bounds.y > 0 && bounds.y + bounds.height < height)

    assert.ok(bounds.x >= 8 && bounds.x + bounds.width < width)

    assert.ok(bounds.width <= (width <= 420 ? width - 16 : 280))

    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      width,
    )

    await historyPanel.locator('.omni-history-list').evaluate((list) => {
      list.scrollTop = 0
    })

    await page.screenshot({
      animations: 'disabled',
      path: '.cache/omni-ui/' + width + '-' + scheme + '-history.png',
    })

    if (scheme === 'dark') {
      await page.keyboard.press('Escape')
    } else {
      await page.mouse.click(5, 225)
    }

    await historyPanel.waitFor({ state: 'hidden' })
  }

  await dock.getByRole('button', { name: '工具', exact: true }).click()
  const toolsPanel = page.locator('.app-form-dialog-drawer .app-form-dialog')

  await toolsPanel.waitFor()

  assert.equal(
    await toolsPanel.evaluate(
      (panel) => getComputedStyle(panel).borderLeftWidth,
    ),
    '0px',
  )

  await page.keyboard.press('Escape')

  await toolsPanel.waitFor({ state: 'hidden' })

  required = true
  const fresh = await browser.newPage({ viewport: { width: 320, height: 568 } })

  await fresh.goto(url.href)
  const access = fresh.getByRole('button', { name: '查看登录状态' })

  await fresh.locator('.cli-login').waitFor()

  assert.equal(calls.filter(({ action }) => action === 'auth.login').length, 0)

  assert.ok(
    await fresh
      .getByRole('button', { name: '发送任务', exact: true })
      .isDisabled(),
  )

  await fresh.getByRole('button', { name: '关闭登录面板' }).click()

  await fresh.locator('.cli-login').waitFor({ state: 'hidden' })

  await access.click()

  await fresh.locator('.cli-login').waitFor()

  await fresh
    .locator('.cli-login')
    .getByText('在电脑登录', { exact: true })
    .click()

  await fresh.locator('.cli-login').waitFor({ state: 'hidden' })

  await access.waitFor({ state: 'hidden' })

  assert.equal(calls.filter(({ action }) => action === 'auth.login').length, 1)

  for (const socket of server.clients) {
    for (let index = 0; index < 13; index++) {
      socket.send(
        JSON.stringify({
          version: 1,
          type: 'event',
          action: 'thread.status',
          payload: {
            threadId: 'background-' + index,
            projectId: 'alpha',
            running: true,
          },
        }),
      )
    }

    socket.send(
      JSON.stringify({
        version: 1,
        type: 'event',
        action: 'thread.status',
        payload: {
          threadId: 'history-0',
          projectId: 'assistant-workspace',
          running: true,
          turnId: 'assistant-task',
          status: 'inProgress',
        },
      }),
    )

    socket.send(
      JSON.stringify({
        version: 1,
        type: 'event',
        action: 'thread.progress',
        payload: {
          threadId: 'history-0',
          projectId: 'assistant-workspace',
          title: '小R历史会话 1',
          text: '小R正在整理资料',
          updatedAt: Date.now(),
        },
      }),
    )
  }

  await fresh.getByRole('button', { name: '会话进展' }).click()

  const freshTasks = fresh.getByRole('region', { name: '项目进展' })

  await fresh.waitForFunction(
    () => document.querySelectorAll('.omni-task').length === 14,
  )

  await freshTasks
    .getByRole('button', { name: new RegExp('小R工作目录.*运行中') })
    .locator('.loading-orbit')
    .waitFor()

  await freshTasks.getByText('小R正在整理资料', { exact: true }).waitFor()

  const progressList = freshTasks.locator('.omni-floating-list')

  assert.ok(
    await progressList.evaluate(
      (list) =>
        list.scrollHeight > list.clientHeight &&
        list.offsetWidth - list.clientWidth === 3,
    ),
  )

  await progressList.getByRole('button').last().scrollIntoViewIfNeeded()

  assert.ok(await progressList.evaluate((list) => list.scrollTop > 0))

  await fresh.screenshot({
    animations: 'disabled',
    path: '.cache/omni-ui/320-progress-scroll.png',
  })

  await fresh.mouse.click(5, 440)

  await freshTasks.waitFor({ state: 'hidden' })

  await fresh.close()

  await models.click()

  await modelMenu.getByRole('menuitemradio', { name: '测试 DeepSeek' }).click()

  await page.waitForFunction(
    () =>
      document
        .querySelector('[aria-label="模型与接入"].omni-dock-button img')
        ?.getAttribute('src') === '/static/icons/deepseek.svg',
  )

  assert.ok(
    calls.some(
      ({ action, request }) =>
        action === 'device.switchCli' && request.cliProvider === apiId,
    ),
  )

  await t.test('全能模式没有会话时自动读取一次 API Key 额度', async () => {
    await home.waitFor()

    await quota.getByText('$4.24', { exact: true }).waitFor({ timeout: 5000 })

    assert.equal(apiUsageReads, 1)

    await quota.click()

    await quotaPanel.getByText('Key 用量与额度', { exact: true }).waitFor()

    assert.equal(await quotaPanel.getByText('正在获取额度').count(), 0)

    await page.keyboard.press('Escape')

    await quotaPanel.waitFor({ state: 'hidden' })

    assert.equal(apiUsageReads, 1)
  })

  await page.setViewportSize({ width: 390, height: 740 })

  await page.emulateMedia({ colorScheme: 'dark' })

  await input.fill('长文字输入框和发送按钮要完整显示。'.repeat(90))

  await history.click()

  await historyPanel.locator('.omni-history-list').waitFor()

  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector('.omni-history')).opacity === '1',
  )
  const historyBounds = await historyPanel.boundingBox()
  const clockStart = new Date()

  await page.clock.install({ time: clockStart })

  await page.clock.pauseAt(new Date(clockStart.getTime() + 1000))
  const finished = threads.get(firstSend.request.threadId)
  const turn = finished.turns.at(-1)
  const finishedStatus = {
    threadId: finished.id,
    projectId: finished.projectId,
    turnId: turn.id,
    title: '项目乙已核对',
    running: false,
    status: 'completed',
  }

  finished.running = false

  turn.status = 'completed'

  for (const socket of server.clients) {
    for (const [action, payload] of [
      ['thread.status', finishedStatus],
      ['thread.status', finishedStatus],
      [
        'thread.status',
        {
          ...finishedStatus,
          projectId: 'assistant-workspace',
          threadId: 'history-0',
          turnId: 'assistant-task',
          title: '资料已整理',
        },
      ],
      [
        'thread.status',
        { threadId: finished.id, projectId: finished.projectId, running: true },
      ],
    ]) {
      socket.send(
        JSON.stringify({ version: 1, type: 'event', action, payload }),
      )
    }
  }

  const completion = page.getByRole('button', {
    name: '查看已完成会话 项目乙已核对',
    exact: true,
  })

  await completion.waitFor()

  assert.equal(await completion.count(), 1)

  const headerBounds = await page.locator('.omni-header').boundingBox()
  const noticeBounds = await completion.boundingBox()
  const editorBounds = await input.boundingBox()

  assert.deepEqual(await historyPanel.boundingBox(), historyBounds)

  assert.ok(headerBounds.y + headerBounds.height <= noticeBounds.y)

  assert.ok(noticeBounds.y + noticeBounds.height <= editorBounds.y)

  const noticeCard = page.locator('.omni-completion').filter({ has: completion })
  const originalViewport = page.viewportSize()

  for (const width of [390, 768]) {
    await page.setViewportSize({ width, height: originalViewport.height })
    const header = await page.locator('.omni-header').boundingBox()
    const card = await noticeCard.boundingBox()

    assert.ok(card.y >= header.y + header.height + 15)

    await completion.click({ trial: true })
  }

  await page.setViewportSize(originalViewport)

  const noticeStyle = await noticeCard.evaluate((element) => ({
      border: getComputedStyle(element).borderTopWidth,
      texture: getComputedStyle(element).backgroundImage,
  }))

  assert.equal(noticeStyle.border, '0px')

  assert.match(noticeStyle.texture, new RegExp('radial-gradient'))

  await page.screenshot({
    path: '.cache/omni-ui/completed-notice.png',
    animations: 'disabled',
  })

  /** 核对卡片执行缓动并移出窗口右侧。
   * @param card 即将关闭的完成提示卡片。
   */
  async function checkSlideOut(card) {
    await card.waitFor({ state: 'attached' })

    assert.ok(
      await card.evaluate(async (element) => {
        element.getBoundingClientRect()
        const transitions = element.getAnimations().filter(
          (animation) => animation.transitionProperty === 'transform',
        )

        await Promise.all(transitions.map((animation) => animation.finished))

        return (
          transitions.length === 1 &&
          element.getBoundingClientRect().left >= innerWidth - 1
        )
      }),
    )

    assert.deepEqual(await historyPanel.boundingBox(), historyBounds)
  }

  const leavingNotice = (title) =>
    page.locator('.omni-completion.is-leaving').filter({ hasText: title })
  const manualNotice = leavingNotice('资料已整理')

  await page.getByRole('button', { name: '关闭完成提示 资料已整理' }).click()

  await checkSlideOut(manualNotice)

  await page.clock.fastForward(260)

  await manualNotice.waitFor({ state: 'detached' })

  await page.clock.fastForward(29739)

  assert.ok(await completion.isVisible())

  await page.clock.fastForward(1)

  const automaticNotice = leavingNotice(finishedStatus.title)

  await checkSlideOut(automaticNotice)

  await page.clock.fastForward(260)

  await automaticNotice.waitFor({ state: 'detached' })

  await page.clock.resume()

  await page.getByRole('group', { name: '小R全能模式功能' }).waitFor()

  await progress.click()

  await tasks.waitFor()

  const finishedTask = tasks.getByRole('button', {
    name: new RegExp('项目乙.*已完成'),
  })

  await finishedTask.waitFor()

  await finishedTask.click()

  await directoryLabel.getByText('项目乙', { exact: true }).waitFor()

  await finishedTask.waitFor({ state: 'detached' })

  await input.click()

  const gamma = [...threads.values()].find(
    (thread) => thread.projectId === 'gamma' && thread.running,
  )
  const gammaTurn = gamma.turns.at(-1)

  gamma.running = false

  gammaTurn.status = 'completed'

  for (const socket of server.clients) {
    socket.send(
      JSON.stringify({
        version: 1,
        type: 'event',
        action: 'thread.status',
        payload: {
          ...finishedStatus,
          threadId: gamma.id,
          projectId: gamma.projectId,
          turnId: gammaTurn.id,
          title: '项目丙已核对',
        },
      }),
    )
  }

  await page
    .getByRole('button', { name: '查看已完成会话 项目丙已核对', exact: true })
    .click()

  await directoryLabel.getByText(longProjectName, { exact: true }).waitFor()

  await page.clock.resume()
  const moreRing = moreButton.locator('.context-ring')

  assert.equal(await moreRing.count(), 0)

  publishContext('thread.context', gamma.id, {
    usedTokens: 86,
    contextWindow: 100,
  })

  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="会话设置"]').ariaDescription ===
      '上下文用量 · 86% 已用',
  )

  await moreButton.click()
  const narrowDetails = await more.boundingBox()
  const narrowDock = await dock.boundingBox()
  const detailsGap = narrowDock.y - narrowDetails.y - narrowDetails.height

  assert.ok(narrowDetails.x >= 0 && narrowDetails.x + narrowDetails.width <= 390)

  assert.ok(detailsGap >= 0 && detailsGap <= 12, String(detailsGap))

  const permission = more.locator('.permission-trigger')

  await permission.getByText('完全访问', { exact: true }).waitFor()

  assert.ok(await permission.evaluate((button) => button.classList.contains('permission-trigger-full')))

  await permission.click()

  await more.locator('.permission-option-full').getByText('操作直接执行', { exact: true }).waitFor()

  await more.locator('.permission-menu').getByText('操作前询问', { exact: true }).click()

  await permission.getByText('操作前询问', { exact: true }).waitFor()

  assert.equal(gamma.permissionMode, 'ask')

  await permission.click()

  await more.locator('.permission-option-full').click()

  await permission.getByText('完全访问', { exact: true }).waitFor()

  assert.equal(gamma.permissionMode, 'full')

  const contextButton = more.locator('.context-trigger')

  await contextButton.click()

  await contextButton.getByText('86% 已用', { exact: true }).waitFor()

  await more
    .locator('.context-popover')
    .getByText('86% 已用', { exact: true })
    .waitFor()

  assert.notEqual(
    await moreRing.locator('.context-progress').getAttribute('r'),
    await contextButton.locator('.context-progress').getAttribute('r'),
  )

  await page.getByText('压缩上下文', { exact: true }).click()

  await moreRing.and(moreButton.locator('.spinning')).waitFor()

  assert.equal(
    await moreButton.getAttribute('aria-description'),
    '正在压缩上下文…',
  )

  assert.ok(
    calls.some(
      ({ action, request }) =>
        action === 'thread.compact' && request.threadId === gamma.id,
    ),
  )

  assert.equal(
    await moreRing.evaluate((ring) => getComputedStyle(ring).animationName),
    'spin',
  )

  await page.emulateMedia({ reducedMotion: 'reduce' })

  assert.equal(
    await moreRing.evaluate((ring) => getComputedStyle(ring).animationName),
    'none',
  )

  publishContext('thread.context', gamma.id, {
    usedTokens: 20,
    contextWindow: 100,
  })

  publishContext('thread.compacted', gamma.id)

  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="会话设置"]').ariaDescription ===
      '上下文用量 · 20% 已用',
  )

  assert.equal(await moreButton.locator('.spinning').count(), 0)

  assert.deepEqual(errors, [])
})
