import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright-core'
import { WebSocketServer } from 'ws'

test('资料和笔记在同一个弹窗内切换，新建后也可以前后浏览', async (context) => {
  const date = '2026-12-20'
  const sources = ['较新资料', '较早资料'].map((title, index) => ({
    id: 'source-' + index,
    title,
    type: 'other',
    date,
    text: `${title}的正文`,
    bytes: 48,
    daily: false,
    format: 'markdown',
  }))
  const notes = [
    {
      id: 'existing',
      category: 'knowledge',
      title: '旧笔记',
      section: '',
      date,
      markdown: '旧笔记的正文',
    },
  ]
  const writes = []
  let nextRead
  const replies = {
    'device.status': { cliProvider: 'codex', capabilities: ['thread.read'] },
    'project.list': [],
    'knowledge.embeddingStatus': { active: 'fixture' },
    'knowledge.status': { sources, documents: notes, settings: {}, models: [] },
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
    socket.on('message', async (raw) => {
      const { action, requestId, payload } = JSON.parse(raw)
      let result = { payload: replies[action] ?? {} }

      if (action === 'knowledge.import') {
        const entry = { ...payload, id: 'added-source', bytes: 48 }

        sources.unshift(entry)

        result = { payload: { id: entry.id } }
      } else if (
        action === 'knowledge.createNote' ||
        action === 'knowledge.editNote'
      ) {
        writes.push({ action, payload })

        const id = payload.id ?? 'added-note'
        const existing = notes.find((note) => note.id === id)

        if (existing) {
          Object.assign(existing, payload)
        } else {
          notes.unshift({ ...payload, date, id })
        }

        result = { payload: { id } }
      } else if (
        action === 'knowledge.source' ||
        action === 'knowledge.document'
      ) {
        const entries = action === 'knowledge.source' ? sources : notes
        const entry = entries.find(({ id }) => id === payload.id)

        result = { payload: entry }

        if (nextRead) {
          const delay = nextRead

          nextRead = undefined

          result = (await delay.promise) ?? result
        }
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
        token: 'knowledge-preview-fixture',
      }),
    })

  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
    ...(process.platform === 'win32' && !process.env.CODER_TEST_CHROME
      ? { channel: 'msedge' }
      : {}),
  })

  context.after(() => browser.close())

  const page = await browser.newPage({ viewport: { width: 1362, height: 866 } })

  page.setDefaultTimeout(9000)

  await page.goto(url.href)

  await page.getByRole('button', { name: '知识库', exact: true }).click()

  await page.getByText('查看全部资料', { exact: true }).click()

  await page.locator('.knowledge-source-title[title="较新资料"]').click()

  const preview = page.locator('.knowledge-preview [role="dialog"]')
  const next = preview.getByRole('button', { name: '下一章' })
  const previous = preview.getByRole('button', { name: '上一章' })
  const close = preview.locator('.app-form-dialog-heading [aria-label^="关闭"]')

  await preview.getByText('较新资料的正文', { exact: true }).waitFor()

  const firstDialog = await preview.elementHandle()
  const delayedSource = Promise.withResolvers()

  nextRead = delayedSource

  await next.click()

  assert.ok(
    await preview.evaluate((el, original) => el === original, firstDialog),
  )

  assert.ok(
    await preview.getByText('较新资料的正文', { exact: true }).isVisible(),
  )

  delayedSource.resolve({ error: { message: '资料读取失败' } })

  await preview.getByText('资料读取失败', { exact: true }).waitFor()

  assert.equal(await preview.getAttribute('aria-label'), '较早资料')

  await preview.getByText('重试', { exact: true }).click()

  await preview.getByText('较早资料的正文', { exact: true }).waitFor()

  assert.ok(
    await preview.evaluate((el, original) => el === original, firstDialog),
  )

  await close.click()

  await page.getByRole('button', { name: '新建资料', exact: true }).press('Enter')

  const sourceForm = page.getByRole('dialog', { name: '新建资料' })

  await sourceForm.getByRole('textbox', { name: '资料标题' }).fill('新资料')

  await sourceForm
    .locator('.tiptap[contenteditable="true"]')
    .fill('新资料的正文')

  await sourceForm.getByText('保存资料', { exact: true }).click()

  await preview.getByText('新资料的正文', { exact: true }).waitFor()

  if (process.env.CODER_KNOWLEDGE_PREVIEW_SCREENSHOT) {
    await page.screenshot({
      path: process.env.CODER_KNOWLEDGE_PREVIEW_SCREENSHOT + '-desktop.png',
      animations: 'disabled',
    })
  }

  await next.click()

  await preview.getByText('较新资料的正文', { exact: true }).waitFor()

  await previous.click()

  await preview.getByText('新资料的正文', { exact: true }).waitFor()

  await close.click()

  await page.setViewportSize({ width: 390, height: 740 })

  await page
    .getByRole('group', { name: '知识库导航' })
    .getByRole('button', { name: '笔记' })
    .click()

  await page.getByText('新增条目', { exact: true }).click()

  await preview.getByRole('textbox', { name: '条目标题' }).fill('新笔记')

  await preview.locator('.tiptap[contenteditable="true"]').fill('新笔记的正文')

  await preview.getByText('预览', { exact: true }).click()

  const noteDialog = await preview.elementHandle()
  const noteBody = preview.locator('.rich-text-preview-body')

  await next.click()

  await noteBody.getByText('旧笔记的正文', { exact: true }).waitFor()

  assert.ok(
    await preview.evaluate((el, original) => el === original, noteDialog),
  )

  await preview.getByText('继续编辑', { exact: true }).click()

  await preview
    .locator('.tiptap[contenteditable="true"]')
    .fill('更新旧笔记的正文')

  await preview.getByText('预览', { exact: true }).click()

  await previous.click()

  await noteBody.getByText('新笔记的正文', { exact: true }).waitFor()

  if (process.env.CODER_KNOWLEDGE_PREVIEW_SCREENSHOT) {
    await page.screenshot({
      path: process.env.CODER_KNOWLEDGE_PREVIEW_SCREENSHOT + '-narrow.png',
      animations: 'disabled',
    })
  }

  assert.deepEqual(
    writes.map(({ action, payload }) => [action, payload.id, payload.title]),
    [
      ['knowledge.createNote', undefined, '新笔记'],
      ['knowledge.editNote', 'existing', '旧笔记'],
    ],
  )

  assert.equal(
    notes.find(({ id }) => id === 'existing').markdown,
    '更新旧笔记的正文',
  )
})
