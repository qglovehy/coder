import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright-core'
import { WebSocketServer } from 'ws'

test('聊天区显示资料检索进度，发送失败后可重试，引用随本轮回复保留', async (context) => {
  const project = {
    id: 'research',
    name: '资料测试',
    path: 'D:\\fixture\\research',
  }
  const initial = {
    id: 'initial',
    status: 'inProgress',
    items: [{ id: 'initial-answer', type: 'agentMessage', text: '上一轮回复' }],
  }
  const thread = {
    id: 'research-chat',
    projectId: project.id,
    name: '测试会话',
    turns: [initial],
    knowledgeScope: 'all',
    running: true,
    updatedAt: Date.now(),
  }
  const replies = {
    'device.status': { cliProvider: 'codex', capabilities: ['thread.read'] },
    'project.list': [project],
    'project.chat': project,
    'thread.list': { threads: [thread], nextCursor: null },
    'thread.resume': { thread, approvals: [], questions: [] },
    'thread.read': { thread, approvals: [], questions: [] },
    'model.list': [],
    'knowledge.source': { title: '引用测试资料', text: '资料全文和上下文' },
  }
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  let pendingSend

  await new Promise((resolve, reject) =>
    server.once('listening', resolve).once('error', reject),
  )

  context.after(() => {
    for (const socket of server.clients) {
      socket.terminate()
    }

    return new Promise((resolve) => server.close(resolve))
  })

  /** 通过工作区连接发送检索或轮次事件。
   * @param action 事件名。
   * @param payload 当前会话的事件数据。
   */
  function publish(action, payload) {
    for (const socket of server.clients) {
      socket.send(
        JSON.stringify({
          version: 1,
          type: 'event',
          action,
          payload: { threadId: thread.id, ...payload },
        }),
      )
    }
  }

  server.on('connection', (socket) => {
    socket.on('message', async (raw) => {
      const { action, requestId } = JSON.parse(raw)
      let result = { payload: replies[action] ?? {} }

      if (action === 'turn.start') {
        publish('thread.knowledgeRetrieval', { stage: 'searching' })

        result = await pendingSend.promise
      }

      socket.send(
        JSON.stringify({
          version: 1,
          type: 'response',
          requestId,
          action,
          ...result,
        }),
      )
    })
  })

  const url = new URL(process.env.CODER_H5_TEST_URL || 'http://127.0.0.1:9006')

  url.hash =
    '/pages/workspace/index?' +
    new URLSearchParams({
      localSetup: JSON.stringify({
        port: server.address().port,
        token: 'chat-knowledge-fixture',
      }),
    })
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
    ...(process.platform === 'win32' && !process.env.CODER_TEST_CHROME
      ? { channel: 'msedge' }
      : {}),
  })

  context.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 1362, height: 866 },
    colorScheme: 'dark',
  })

  page.setDefaultTimeout(8000)

  await page.goto(url.href)

  await page.locator('.omni-greeting').waitFor()

  publish('thread.status', { projectId: project.id, running: true })

  await page.getByRole('button', { name: '会话进展', exact: true }).click()

  await page
    .getByRole('region', { name: '项目进展' })
    .getByRole('button', { name: new RegExp(project.name) })
    .click()
  const chat = page.locator('.chat-viewport')

  await chat.getByText('上一轮回复', { exact: true }).waitFor()

  initial.status = 'completed'

  thread.running = false

  publish('turn.completed', { turnId: initial.id, turn: initial })
  const input = page.getByRole('textbox', { name: '任务输入' })
  const send = page.getByRole('button', { name: '发送任务', exact: true })
  const searching = '正在检索资料…'
  const searchingStatus = chat
    .getByRole('status')
    .filter({ hasText: searching })
  const task = '请参考资料回答'

  pendingSend = Promise.withResolvers()

  await input.fill(task)

  await send.click()

  await page.getByText(searching, { exact: true }).waitFor()

  assert.equal(await searchingStatus.count(), 1)

  assert.equal(await page.getByText(searching, { exact: true }).count(), 1)

  for (const width of [1362, 390]) {
    await page.setViewportSize({ width, height: 866 })

    const bounds = await searchingStatus.boundingBox()
    const frame = await chat.boundingBox()

    assert.ok(
      bounds.x >= frame.x && bounds.x + bounds.width <= frame.x + frame.width,
    )

    assert.ok(
      bounds.y >= frame.y && bounds.y + bounds.height <= frame.y + frame.height,
    )

    if (process.env.CODER_KNOWLEDGE_SCREENSHOT) {
      await page.screenshot({
        path: process.env.CODER_KNOWLEDGE_SCREENSHOT + '-' + width + '.png',
      })
    }
  }

  pendingSend.resolve({ error: { message: '测试发送失败' } })

  await page
    .getByText(searching, { exact: true })
    .waitFor({ state: 'detached' })

  assert.equal(await input.inputValue(), task)

  await page.setViewportSize({ width: 1362, height: 866 })

  pendingSend = Promise.withResolvers()

  await send.click()

  await chat.getByText(searching, { exact: true }).waitFor()
  const citations = [
    {
      id: 'source',
      kind: 'source',
      number: 1,
      title: '引用测试资料',
      date: '',
      excerpt: '点击后显示的测试原文',
    },
  ]
  const found = '已引用 1 段资料'

  publish('thread.knowledgeRetrieval', { stage: 'found', citations })

  await chat.getByText(found, { exact: true }).waitFor()

  assert.equal(await page.getByText(found, { exact: true }).count(), 1)

  const submitted = {
    id: 'reference-turn',
    status: 'inProgress',
    knowledgeCitations: citations,
    items: [{ id: 'reference-input', type: 'userMessage', text: task }],
  }

  thread.turns.push(submitted)

  thread.running = true

  publish('turn.started', { turnId: submitted.id, turn: submitted })

  pendingSend.resolve({ payload: submitted })

  await page.getByText(found, { exact: true }).waitFor({ state: 'detached' })
  const reference = chat.locator('[aria-label="查看引用 [1] 引用测试资料"]')

  await reference.waitFor()

  assert.equal(await reference.count(), 1)

  await reference.click()

  await page.getByText(citations[0].excerpt, { exact: true }).waitFor()

  await page.getByRole('button', { name: '全文', exact: true }).click()

  await page
    .getByText(replies['knowledge.source'].text, { exact: true })
    .waitFor()
})
