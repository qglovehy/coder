import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tsImport } from 'tsx/esm/api'
import { chromium } from 'playwright-core'
import sharp from 'sharp'
import { WebSocketServer } from 'ws'

// 启动 npm run dev 后执行 node --test scripts/tests/desktop-pet-workbench.integration.mjs。
const origin = process.env.CODER_H5_TEST_URL || 'http://127.0.0.1:9006'
const conversations = [
  { id: 't1', projectId: 'p', name: '等待回复' },
  { id: 't2', projectId: 'p', name: '等待审批' },
]

test('桌宠工作台入口处理会话选择、重试、空态及设置和知识库跳转', async (t) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })

  await new Promise((resolve, reject) =>
    server.once('listening', resolve).once('error', reject),
  )

  t.after(() => {
    for (const client of server.clients) {
      client.terminate()
    }

    return new Promise((resolve) => server.close(resolve))
  })

  const { PersonalKnowledge } = await tsImport(
    '../../apps/pc-agent/src/services/PersonalKnowledge.ts',
    import.meta.url,
  )
  const { PromptLibrary } = await tsImport(
    '../../apps/pc-agent/src/services/PromptLibrary.ts',
    import.meta.url,
  )
  const { formatRichText } = await tsImport(
    '../../apps/pc-agent/src/services/RichTextFormat.ts',
    import.meta.url,
  )
  const directory = await mkdtemp(join(tmpdir(), 'coder-workbench-knowledge-'))
  const promptLibrary = new PromptLibrary(
    join(directory, 'prompt-library.json'),
  )

  t.after(() => rm(directory, { recursive: true, force: true }))
  const chatExport = join(directory, '聊天导出')
  const desktop = join(directory, '桌面')

  await mkdir(chatExport)

  await mkdir(desktop)

  await mkdir(join(directory, 'private'))

  await writeFile(join(chatExport, '对话.txt'), '小周：先验证方案再交付。')
  let formatAttempts = 0
  let importFormatAttempts = 0
  const textModels = {
    list: () => [
      { id: 'api-fixture', label: 'API 模型接入' },
      {
        id: 'cli:codex2:gpt-6.2-astra',
        label: 'GPT-6.2-Astra · Codex2',
        efforts: ['medium', 'high', 'xhigh'],
      },
    ],
    complete: async (id, instruction, input, effort) => {
      if (instruction.startsWith('将输入内容整理')) {
        const doc = JSON.parse(input)

        if (doc.html.includes('待整理的资料内容')) {
          importFormatAttempts++

          await new Promise((resolve) => setTimeout(resolve, 350))

          if (importFormatAttempts === 1) {
            throw new Error('模型暂时不可用')
          }

          return '<h2>资料重点</h2><p>待整理的资料内容</p>'
        }

        assert.equal(id, 'cli:codex2:gpt-6.2-astra')

        assert.equal(effort, 'high')

        assert.match(JSON.parse(input).html, new RegExp('编辑后的条目正文'))

        assert.match(instruction, new RegExp('Tiptap.*ProseMirror'))

        assert.match(instruction, new RegExp('可用工具'))

        assert.match(instruction, new RegExp('文章模板参考'))

        formatAttempts++

        await new Promise((resolve) => setTimeout(resolve, 350))

        if (formatAttempts % 2 === 1) {
          throw new Error('模型暂时不可用')
        }

        return '<h2>年度回顾</h2><p>编辑后的条目正文</p>'
      }

      assert.equal(JSON.parse(input).selfSpeaker, '小周')

      assert.match(input, new RegExp('先验证方案再交付'))

      return '## 决策观察\n\n小周会先通过验证确认交付方案。'
    },
  }
  const library = new PersonalKnowledge(
    textModels,
    join(directory, 'private', 'library'),
    undefined,
    undefined,
    async () => desktop,
  )
  let syncedChatFolder = ''
  const imported = new Set()
  let firstSource
  const resumed = []
  const knowledgeWrites = new Map()
  const entries = new Map()
  const generatedPictures = await Promise.all(
    ['#8ba4cf', '#cda175'].map((background) =>
      sharp({ create: { width: 240, height: 135, channels: 3, background } })
        .png()
        .toBuffer(),
    ),
  )
  const generatedFiles = generatedPictures.map((bytes, index) => ({
    id: 'generated-fixture-' + index,
    name: '生成图片 ' + (index + 1) + '.png',
    kind: 'image',
    mime: 'image/png',
    size: bytes.length,
  }))
  let sentOriginal = ''
  let pending = conversations
  let shouldFail = false
  let failDeletion = false
  let storageDeletes = 0
  let storageStarts = 0
  let migrationSocket
  const migratedDirectory = 'D:\\.coder'
  const retainedDirectory = 'C:\\Users\\fixture\\.coder'
  const { promise: storageCheck, resolve: finishStorageCheck } =
    Promise.withResolvers()
  const responses = {
    'device.status': {
      cliProvider: 'codex',
      cliProviders: ['codex'],
      capabilities: [
        'workspace.unified',
        'settings.agents',
        'thread.read',
        'thread.knowledgeScope',
        'device.desktopPetStatus',
        'attachment.upload',
      ],
    },
    'project.list': [{ id: 'p', name: '测试项目', directory: '/fixture' }],
    'thread.list': { threads: [], nextCursor: null },
    'model.list': [],
    'usage.read': { buckets: [], fetchedAt: Date.now() },
    'mail.configuration': { configured: false },
    'knowledge.models': [
      { id: 'cli:codex2:gpt-6.2-sol', label: 'GPT-6.2-Sol · Codex2' },
      {
        id: 'cli:codex2:gpt-6.2-astra',
        label: 'GPT-6.2-Astra · Codex2',
        efforts: ['medium', 'high', 'xhigh'],
        defaultEffort: 'medium',
      },
      { id: 'api-fixture', label: 'API 模型接入' },
      {
        id: 'cli:codex:gpt-6.1-sol',
        label: 'GPT-6.1-Sol · Codex',
        efforts: ['low', 'high', 'xhigh'],
        defaultEffort: 'low',
      },
    ],
    'knowledge.status': {
      personaCore: true,
      growthRecords: true,
      sources: [],
      models: [],
      settings: {
        dailyRecordSoul: false,
        dailyEnabled: false,
        dailyTime: '21:00',
        modelId: '',
      },
      analysis: null,
      profileChat: null,
      documents: [],
      dailyStatus: null,
      nativeOpen: true,
      organizedSources: true,
      desktopExport: true,
      backupImport: true,
      chatFolderAnalysis: null,
    },
    'directory.select': { path: 'D:\\大项目' },
    'knowledge.storageStatus': {
      supported: true,
      retainsBackup: true,
      canCancelMigration: true,
      current: 'C:\\Users\\fixture\\.coder',
      free: 128 * 1024 ** 2,
      total: 99 * 1024 ** 3,
      low: true,
      last: {
        id: 'fixture-failed-move',
        status: 'failed',
        target: migratedDirectory,
        message:
          '移开原 .coder 目录失败：EPERM · rename · C:\\Users\\fixture\\.coder',
      },
    },
    'knowledge.storageTarget': {
      supported: true,
      target: 'D:\\.coder',
      free: 99 * 1024 ** 3,
    },
    'settings.status': { desktopPetAvailable: true },
    'device.desktopPetStatus': {
      available: true,
      visible: true,
      enabled: true,
      name: '小码',
      opacity: 100,
      scale: '100',
      layer: 'top',
      color: '#7CF5CA',
      glowColor: '#83C4FF',
      glowEnabled: true,
      blinkEnabled: true,
      motionEnabled: true,
      customSkin: false,
      sampleAvailable: true,
      activeSkinId: '',
      skins: [],
    },
  }

  let uninstallRequests = 0

  server.on('connection', (socket) => {
    socket.on('message', async (raw) => {
      const { action, requestId, payload: request } = JSON.parse(raw)
      let payload = responses[action] ?? {}
      let error

      if (action === 'device.auth' && request.token !== 'fixture-only') {
        error = { message: '测试口令无效' }
      } else if (action === 'device.openUninstaller') {
        uninstallRequests++

        payload = { url: '/__coder/uninstall/#' + 'a'.repeat(64) }
      } else if (action === 'device.desktopPetPending') {
        if (shouldFail) {
          error = { message: '待处理会话暂不可用' }

          shouldFail = false
        } else {
          payload = pending
        }
      } else if (action === 'thread.resume') {
        const thread = conversations.find(
          (item) => item.id === request.threadId,
        )

        resumed.push(request.threadId)

        payload = {
          thread: {
            ...thread,
            turns:
              request.threadId === 't1'
                ? [
                    {
                      id: 'completed-chat-turn',
                      status: 'completed',
                      items: [
                        {
                          id: 'question',
                          type: 'userMessage',
                          text: '发布前看什么？',
                        },
                        {
                          id: 'tool',
                          type: 'commandExecution',
                          text: '执行日志',
                        },
                        {
                          id: 'answer',
                          type: 'agentMessage',
                          text: '发布前检查告警。',
                        },
                      ],
                    },
                  ]
                : [],
            updatedAt: Date.now(),
          },
          approvals: [],
          questions: [],
        }
      } else if (action === 'thread.start') {
        knowledgeWrites.set(action, request)

        payload = {
          id: 'fixture-scoped-chat',
          projectId: request.projectId,
          knowledgeScope: request.knowledgeScope,
          name: '新会话',
          turns: [],
          updatedAt: Date.now(),
        }
      } else if (action === 'thread.knowledgeScope') {
        knowledgeWrites.set(action, request)

        payload = { knowledgeScope: request.scope }
      } else if (action === 'turn.start') {
        payload = { id: 'fixture-scoped-turn', status: 'completed', items: [] }
      } else if (action === 'settings.agents') {
        payload = promptLibrary.read()
      } else if (action === 'settings.agentsSave') {
        payload = promptLibrary.save(request)

        if (!payload.conflict) {
          for (const peer of server.clients) {
            peer.send(
              JSON.stringify({
                version: 1,
                type: 'event',
                action: 'settings.agentsChanged',
                payload,
              }),
            )
          }
        }
      } else if (action === 'image.generate') {
        assert.equal(request.text, '/生图 2 山间日出')

        payload = {
          id: 'fixture-image-turn',
          status: 'completed',
          items: [
            {
              id: 'fixture-image-request',
              type: 'userMessage',
              text: request.text,
            },
            {
              id: 'fixture-image-reply',
              type: 'agentMessage',
              text: '已生成 2 张图片',
              attachments: generatedFiles,
            },
          ],
        }
      } else if (
        action === 'attachment.read' &&
        generatedFiles.some(({ id }) => id === request.id)
      ) {
        const index = generatedFiles.findIndex(({ id }) => id === request.id)
        const bytes = generatedPictures[index]

        payload = { data: bytes.toString('base64'), offset: bytes.length }
      } else if (action === 'knowledge.storageTarget') {
        assert.deepEqual(request, { parent: 'D:\\', quick: true })

        void storageCheck.then(() =>
          socket.send(
            JSON.stringify({
              version: 1,
              type: 'response',
              action,
              requestId,
              payload,
            }),
          ),
        )

        return
      } else if (action === 'knowledge.storageStartMigration') {
        assert.deepEqual(request, { parent: 'D:\\', target: migratedDirectory })

        migrationSocket = socket
        const id = ++storageStarts === 1 ? 'fixture-cancel' : 'fixture-move'

        responses['knowledge.storageStatus'].migration = {
          id,
          target: migratedDirectory,
          phase: 'copying',
          copied: 1,
          total: 4,
          copiedBytes: 64 * 1024 ** 2,
          bytes: 256 * 1024 ** 2,
        }

        payload = { restarting: true, id }
      } else if (action === 'knowledge.storageCancelMigration') {
        assert.deepEqual(request, { id: 'fixture-cancel' })

        responses['knowledge.storageStatus'].migration.phase = 'cancelling'

        payload = { cancelling: true }
      } else if (action === 'knowledge.storageDeleteBackup') {
        assert.deepEqual(request, { id: 'fixture-move' })

        migrationSocket = socket

        storageDeletes++

        payload = {
          restarting: true,
          deletionId: 'fixture-deletion-' + storageDeletes,
        }
      } else if (
        action === 'knowledge.chatTurnList' ||
        action === 'knowledge.setChatTurn'
      ) {
        knowledgeWrites.set(action, request)

        payload = library.handle(action, request)

        if (action === 'knowledge.setChatTurn') {
          const state = responses['knowledge.status']
          const chatTurns = library
            .handle('knowledge.status', {})
            .sources.filter(({ type }) => type === 'chatTurn')

          for (const source of state.sources.filter(
            ({ type }) => type === 'chatTurn',
          )) {
            imported.delete(source.id)
          }

          for (const { id } of chatTurns) {
            imported.add(id)
          }

          state.sources = [
            ...state.sources.filter(({ type }) => type !== 'chatTurn'),
            ...chatTurns,
          ]
        }
      } else if (action === 'knowledge.chatFolderAnalyze') {
        knowledgeWrites.set(action, request)

        payload = library.handle(action, request)
      } else if (action === 'knowledge.openSourcesDirectory') {
        knowledgeWrites.set(action, true)

        payload = { opened: true }
      } else if (
        action === 'knowledge.export' ||
        action.startsWith('knowledge.backup')
      ) {
        payload = await library.handle(action, request)
      } else if (action === 'knowledge.status') {
        const snapshot = library.handle(action, {})
        const status = snapshot.chatFolderAnalysis

        responses[action].chatFolderAnalysis = status

        if (
          status?.status === 'ready' &&
          syncedChatFolder !== status.sourceId
        ) {
          syncedChatFolder = status.sourceId
          const metadata = snapshot.sources.find(
            ({ id }) => id === status.sourceId,
          )

          assert.ok(metadata)

          imported.add(metadata.id)

          responses[action].sources.push(metadata)
        }
      } else if (action === 'knowledge.conversationModules') {
        payload = library.conversationModules()

        if (entries.has('fixture-folder')) {
          payload.push({
            id: 'folder:fixture-folder',
            title: '大项目',
            group: 'sources',
          })
        }
      } else if (
        ['knowledge.createNote', 'knowledge.editNote'].includes(action)
      ) {
        const files = request.attachmentIds?.length
          ? {
              images: [
                {
                  mime: 'image/png',
                  bytes: Buffer.from(
                    knowledgeWrites.get('attachment.chunk').data,
                    'base64',
                  ),
                },
              ],
              materials: [{ name: '截图.png', image: 1 }],
            }
          : undefined

        payload = library.handle(action, request, files)
        const doc = library.handle('knowledge.document', payload)

        entries.set(doc.id, doc)

        responses['knowledge.status'].documents = [
          doc,
          ...responses['knowledge.status'].documents.filter(
            ({ id }) => id !== doc.id,
          ),
        ]
      } else if (action === 'knowledge.renameNoteSection') {
        try {
          payload = library.handle(action, request)

          responses['knowledge.status'].documents = responses[
            'knowledge.status'
          ].documents.map((entry) => {
            const updated = library.handle('knowledge.document', {
              id: entry.id,
            })

            entries.set(entry.id, updated)

            return updated
          })
        } catch (cause) {
          error = { message: cause.message }
        }
      } else if (action === 'knowledge.noteImage') {
        payload = library.handle(action, request)
      } else if (action === 'editor.models') {
        payload = textModels.list()
      } else if (action === 'editor.format') {
        try {
          payload = await formatRichText(textModels, request)
        } catch (cause) {
          error = { message: cause.message }
        }
      } else if (
        [
          'knowledge.import',
          'knowledge.configure',
          'knowledge.analyze',
        ].includes(action)
      ) {
        knowledgeWrites.set(action, request)

        if (action === 'knowledge.import') {
          payload = library.handle(action, request)
          const material = library.handle('knowledge.source', payload)
          const { text, ...metadata } = material

          assert.equal(text, request.text)

          imported.add(payload.id)

          if (request.type !== 'chatTurn') {
            firstSource ??= payload.id
          }

          responses['knowledge.status'].sources.push(metadata)

          entries.set(payload.id, material)
        }
      } else if (action === 'knowledge.fileBegin') {
        knowledgeWrites.set(action, request)

        payload = { id: 'fixture-upload' }
      } else if (action === 'knowledge.fileChunk') {
        sentOriginal = request.data

        payload = { offset: Buffer.from(sentOriginal, 'base64').length }
      } else if (action === 'knowledge.fileFinish') {
        const file = knowledgeWrites.get('knowledge.fileBegin')
        const material = { ...request, id: 'fixture-file', file, bytes: 0 }

        entries.set(material.id, material)

        responses['knowledge.status'].sources.push(material)

        payload = { id: material.id }
      } else if (action === 'knowledge.fileRead') {
        payload = {
          data: sentOriginal,
          offset: Buffer.from(sentOriginal, 'base64').length,
        }
      } else if (action === 'knowledge.folderAdd') {
        knowledgeWrites.set(action, request)

        payload = { id: 'fixture-folder' }
        const folder = {
          id: payload.id,
          title: '大项目',
          folder: { path: request.path },
          type: 'document',
          bytes: 0,
          date: '2026-12-06',
        }

        entries.set(payload.id, folder)

        responses['knowledge.status'].sources.push(folder)
      } else if (action === 'knowledge.folderList') {
        payload = {
          path: '',
          next: null,
          entries: [
            { name: '验收单.docx', path: '验收单.docx', directory: false },
          ],
        }
      } else if (action === 'knowledge.folderOpen') {
        knowledgeWrites.set(action, request)

        payload = { opened: true }
      } else if (action === 'attachment.begin') {
        knowledgeWrites.set(action, request)

        payload = { id: 'note-image-upload' }
      } else if (action === 'attachment.chunk') {
        knowledgeWrites.set(action, request)

        payload = { offset: Buffer.from(request.data, 'base64').length }
      } else if (action === 'attachment.finish') {
        const { name, size, mime } = knowledgeWrites.get('attachment.begin')

        payload = { id: 'note-image-upload', name, size, mime, kind: 'image' }
      } else if (action === 'attachment.cancel') {
        payload = { id: request.id }
      } else if (
        action === 'knowledge.document' ||
        action === 'knowledge.source'
      ) {
        payload = imported.has(request.id)
          ? library.handle(action, request)
          : entries.get(request.id)
      } else if (action === 'knowledge.editSource') {
        knowledgeWrites.set(action, request)

        payload = library.handle(action, request)
        const { text, ...metadata } = library.handle('knowledge.source', {
          id: request.id,
        })

        entries.set(request.id, { ...metadata, text })

        responses['knowledge.status'].sources = responses[
          'knowledge.status'
        ].sources.map((item) => (item.id === request.id ? metadata : item))
      } else if (action === 'knowledge.deleteSource') {
        knowledgeWrites.set(action, request)

        payload = library.handle(action, request)

        imported.delete(request.id)

        entries.delete(request.id)

        responses['knowledge.status'].sources = responses[
          'knowledge.status'
        ].sources.filter(({ id }) => id !== request.id)
      } else if (action === 'knowledge.deleteDocument') {
        knowledgeWrites.set(action, request)

        if (failDeletion) {
          error = { message: '临时无法删除条目' }

          failDeletion = false
        } else {
          if (
            library
              .handle('knowledge.status', {})
              .documents.some(({ id }) => id === request.id)
          ) {
            library.handle(action, request)
          }

          entries.delete(request.id)

          responses['knowledge.status'].documents = responses[
            'knowledge.status'
          ].documents.filter(({ id }) => id !== request.id)

          payload = { id: request.id }
        }
      }

      socket.send(
        JSON.stringify({
          version: 1,
          type: 'response',
          requestId,
          action,
          payload,
          error,
        }),
      )
    })
  })

  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
  })

  t.after(() => browser.close())

  const page = await browser.newPage({ viewport: { width: 1060, height: 800 } })

  await page.emulateMedia({ colorScheme: 'dark' })

  await page.addInitScript(() => {
    if (location.protocol.startsWith('http')) {
      const key = 'coder:preferences:v1'
      const preferences = JSON.parse(localStorage.getItem(key) || '{}')

      localStorage.setItem(
        key,
        JSON.stringify({ ...preferences, themeMode: 'system' }),
      )
    }
  })

  page.on('pageerror', (error) => {
    if (process.env.CODER_UI_TEST_DIAGNOSTICS) {
      console.error(error.message)
    }
  })
  const dialog = page.getByRole('dialog', { name: '待处理会话' })

  page.setDefaultTimeout(15000)

  /** 验证输入框的边框颜色随焦点切换，尺寸保持稳定。
   * @param frame 输入框外层。
   * @param editor 实际获取焦点的文字输入区。
   */
  async function verifyComposerFocus(frame, editor) {
    const readStyle = () =>
      frame.evaluate((element) => {
        const style = getComputedStyle(element)
        const color = document.createElement('span').style

        color.color = style.getPropertyValue('--control-accent').trim()

        return {
          accent: color.color,
          background: style.backgroundColor,
          border: style.borderTopColor,
          width: style.borderWidth,
        }
      })

    await editor.blur()
    const idle = await readStyle()
    const bounds = await frame.boundingBox()

    assert.equal(idle.width, '1px')

    assert.equal(idle.border, idle.background)

    await editor.click()
    const focused = await readStyle()

    assert.notEqual(focused.accent, focused.background)

    assert.equal(focused.border, focused.accent)

    assert.equal(focused.width, '1px')

    assert.deepEqual(await frame.boundingBox(), bounds)

    await editor.blur()

    assert.deepEqual(await readStyle(), idle)
  }

  /** 模拟桌宠菜单在独立页面打开工作台。
   * @param destination 菜单对应的工作台入口。
   */
  async function visit(destination) {
    await page.goto('about:blank')
    const url = new URL(origin)
    const options = new URLSearchParams({
      localSetup: JSON.stringify({
        port: server.address().port,
        token: 'fixture-only',
      }),
      desktopPet: destination,
    })

    url.hash = '/pages/workspace/index?' + options.toString()

    await page.goto(url.href)
  }

  await visit('pending')

  await dialog.getByRole('button', { name: '等待审批' }).click()

  await dialog.waitFor({ state: 'hidden' })

  assert.deepEqual(resumed, ['t2'])

  assert.equal(new URL(page.url()).hash, '#/pages/workspace/index')

  pending = conversations.slice(0, 1)

  await visit('pending')

  await page.getByText('等待回复', { exact: true }).first().waitFor()

  await dialog.waitFor({ state: 'hidden' })

  assert.deepEqual(resumed, ['t2', 't1'])

  const captureTurn = page.getByRole('button', {
    name: '添加到资料库',
    exact: true,
  })

  await captureTurn.click()

  await page.getByText('对话已添加到资料库', { exact: true }).waitFor()

  assert.equal(
    knowledgeWrites.get('knowledge.setChatTurn').text,
    '提问\n\n发布前看什么？\n\n回答\n\n发布前检查告警。',
  )

  await page.getByRole('button', { name: '取消添加', exact: true }).click()

  await captureTurn.waitFor()

  assert.equal(knowledgeWrites.get('knowledge.setChatTurn').saved, false)

  await captureTurn.hover()

  assert.ok((await captureTurn.boundingBox()).height <= 32)

  assert.notEqual(
    await captureTurn.evaluate(
      (button) => getComputedStyle(button).backgroundColor,
    ),
    'rgba(0, 0, 0, 0)',
  )

  await captureTurn.click()

  await page.getByRole('button', { name: '取消添加', exact: true }).waitFor()

  shouldFail = true

  pending = []

  await visit('pending')

  await dialog.getByText('重试', { exact: true }).click()

  await dialog.getByText('暂无需要回复或审批的会话').waitFor()

  assert.deepEqual(resumed, ['t2', 't1'])

  await visit('settings')

  await page.getByText('桌面显示', { exact: true }).waitFor()

  assert.equal(new URL(page.url()).hash, '#/pages/workspace/index')

  await t.test('卸载提醒可取消、去导出或进入卸载流程', async () => {
    const settings = page.locator('.settings-dialog')
    const configure = page.locator('.settings-category[aria-label="配置"]')
    const uninstall = settings.locator('[aria-label="卸载 CodeR"]')
    const reminder = page.getByRole('dialog', { name: '卸载前请导出知识库' })

    await configure.click()

    await uninstall.click()

    await reminder.getByText('确认卸载', { exact: true }).waitFor()

    await page.keyboard.press('Escape')

    await reminder.waitFor({ state: 'hidden' })

    await uninstall.click()

    await reminder.getByText('去导出', { exact: true }).click()

    await settings.waitFor({ state: 'hidden' })

    await page
      .locator('.knowledge-page-header')
      .getByRole('button', { name: '导出知识库', exact: true })
      .waitFor()

    assert.equal(uninstallRequests, 0)

    await visit('settings')

    await configure.click()

    await uninstall.click()

    await page
      .context()
      .route('**/__coder/uninstall/', (route) =>
        route.fulfill({ body: 'uninstaller fixture' }),
      )
    const popup = page.waitForEvent('popup')

    await reminder.getByText('确认卸载', { exact: true }).click()
    const uninstallPage = await popup

    await uninstallPage.waitForURL('**/__coder/uninstall/#*')

    assert.equal(uninstallRequests, 1)

    await uninstallPage.close()
  })

  await visit('settings')

  await page.locator('.settings-category[aria-label="存储迁移"]').click()
  const migration = page.getByRole('region', { name: '存储迁移' })

  await migration
    .getByText('C:\\Users\\fixture\\.coder', { exact: true })
    .waitFor()

  await migration.getByText(new RegExp('磁盘空间不足')).waitFor()

  await migration.getByText('上次迁移未完成', { exact: true }).waitFor()
  const errorDetail = migration.getByText(new RegExp('EPERM · rename'))

  assert.equal(await errorDetail.count(), 0)

  await migration.getByText('查看错误详情', { exact: true }).click()

  await errorDetail.waitFor()

  responses['directory.select'] = { path: 'D:\\' }

  await migration.getByText('选择目录', { exact: true }).click()

  await migration.getByText('正在检查目标磁盘…').waitFor()

  finishStorageCheck()

  await migration.getByText('迁移到 D:\\.coder · 可用 99.0 GB').waitFor()

  responses['directory.select'] = { path: 'D:\\大项目' }

  await migration.getByText('迁移 .coder', { exact: true }).click()

  await page.getByText('迁移 CodeR 数据', { exact: true }).waitFor()

  await page.getByText(new RegExp('将 \\.coder 的资料和配置迁移到 D:\\\\\\.coder')).waitFor()

  await page.getByText(new RegExp('可能需要数分钟或更久')).waitFor()

  await page.getByText('开始迁移', { exact: true }).click()
  const migrating = page.getByRole('dialog', { name: '正在迁移 CodeR 数据' })
  const progress = migrating.getByRole('progressbar', { name: '迁移进度' })
  const migrationViewport = page.viewportSize()

  await migrating.getByText('25%', { exact: true }).waitFor()

  assert.equal(await progress.getAttribute('aria-valuenow'), '25')

  assert.ok((await migrating.boundingBox()).width >= 480)

  await page.setViewportSize({ width: 390, height: 800 })

  const compactProgress = await migrating.boundingBox()

  assert.ok(compactProgress.x >= 16)

  assert.ok(compactProgress.x + compactProgress.width <= 374)

  await page.setViewportSize(migrationViewport)

  await page.keyboard.press('Escape')

  assert.equal(await migrating.isVisible(), true)

  const cancelMigration = migrating.getByRole('button', {
    name: '取消本次迁移',
  })
  const [red, green, blue, opacity] = await cancelMigration.evaluate(
    (button) =>
      getComputedStyle(button)
        .backgroundColor.match(new RegExp('[\\d.]+', 'g'))
        ?.map(Number) ?? [],
  )

  assert.ok(red > green && red > blue && opacity > 0 && opacity < 1)

  const [dialogBox, cancelBox] = await Promise.all([
    migrating.boundingBox(),
    cancelMigration.boundingBox(),
  ])

  assert.ok(
    Math.abs(
      dialogBox.x + dialogBox.width / 2 - cancelBox.x - cancelBox.width / 2,
    ) < 1,
  )

  assert.ok(cancelBox.y > (await progress.boundingBox()).y)

  await page.keyboard.press('Tab')

  assert.equal(
    await cancelMigration.evaluate(
      (button) => button === document.activeElement,
    ),
    true,
  )

  await page.keyboard.press('Enter')

  await migrating.getByText('正在取消迁移…').waitFor()

  delete responses['knowledge.storageStatus'].migration

  responses['knowledge.storageStatus'].last = {
    id: 'fixture-cancel',
    status: 'cancelled',
    target: migratedDirectory,
    message: '本次迁移已取消，原资料保留在当前目录',
  }

  await migrating.waitFor({ state: 'hidden' })

  await migration.getByText(new RegExp('本次迁移已取消')).waitFor()

  await migration.getByText('迁移 .coder', { exact: true }).click()

  await page.getByText('开始迁移', { exact: true }).click()

  await migrating.getByText('25%', { exact: true }).waitFor()

  await page.mouse.click(8, 8)

  assert.equal(await migrating.isVisible(), true)

  responses['knowledge.storageStatus'].migration = {
    id: 'fixture-move',
    target: migratedDirectory,
    phase: 'switching',
  }

  await migrating.getByText('正在切换数据目录并重连…').waitFor()

  assert.equal(await cancelMigration.isDisabled(), true)

  migrationSocket.terminate()

  await migrating.getByText('等待电脑重新连接…').waitFor()

  responses['knowledge.storageStatus'].current = migratedDirectory

  delete responses['knowledge.storageStatus'].migration

  responses['knowledge.storageStatus'].last = {
    id: 'fixture-move',
    status: 'completed',
    target: migratedDirectory,
    retained: retainedDirectory,
    message: '迁移已完成，原资料已保留',
  }
  const reviewBackup = page.getByRole('dialog', {
    name: '迁移完成，是否删除原资料？',
  })

  await reviewBackup.getByText(retainedDirectory, { exact: false }).waitFor()

  await reviewBackup.getByText('手动删除', { exact: true }).click()

  await migration.getByText(retainedDirectory, { exact: true }).waitFor()

  assert.equal(storageDeletes, 0)

  await migration.getByText('处理原资料', { exact: true }).click()

  await reviewBackup.getByText('确认删除', { exact: true }).click()

  const cleaning = page.getByRole('dialog', { name: '正在删除原资料' })

  await cleaning.getByText('正在准备删除旧目录…').waitFor()

  migrationSocket.terminate()

  await cleaning.getByText('电脑正在清理旧目录，请等待自动重连…').waitFor()

  const completedStorage = responses['knowledge.storageStatus'].last

  completedStorage.deletion = {
    id: 'fixture-deletion-1',
    status: 'failed',
    message: '删除原资料失败：旧目录仍被占用',
  }

  await cleaning.waitFor({ state: 'hidden' })

  await migration.getByText(completedStorage.deletion.message).waitFor()

  await migration.getByText(retainedDirectory, { exact: true }).waitFor()

  await migration.getByText('处理原资料', { exact: true }).click()

  await reviewBackup.getByText('确认删除', { exact: true }).click()

  await cleaning.getByText('正在准备删除旧目录…').waitFor()

  delete completedStorage.retained

  completedStorage.deletion = { id: 'fixture-deletion-2', status: 'completed' }

  completedStorage.message = '迁移已完成，原资料已删除'

  await cleaning.waitFor({ state: 'hidden' })

  await migration.getByText('迁移已完成，原资料已删除').waitFor()

  assert.equal(storageDeletes, 2)

  await visit('knowledge')

  await page.getByText('最近资料', { exact: true }).waitFor()

  await t.test(
    '知识库首页可导出 ZIP，再导入还原并在桌面保留旧库备份',
    async () => {
      const header = page
        .locator('.knowledge-page-header')
        .filter({ hasText: '个人知识库' })
      const exportLibrary = header.getByRole('button', { name: '导出知识库', exact: true })

      await header.getByRole('button', { name: '新建资料', exact: true }).waitFor()

      const importLibrary = header.getByRole('button', { name: '导入知识库', exact: true })

      await importLibrary.waitFor()

      assert.ok(
        (await importLibrary.boundingBox()).x >
          (await exportLibrary.boundingBox()).x,
      )

      await exportLibrary.click()
      const exported = page.getByText(new RegExp('^已保存到电脑桌面 · 个人知识库 .+\\.zip$'))

      await exported.waitFor()
      const zipName = (await exported.textContent()).split(' · ')[1]

      assert.equal(
        (await readFile(join(desktop, zipName))).subarray(0, 4).toString('hex'),
        '504b0304',
      )

      const choosing = page.waitForEvent('filechooser')

      await importLibrary.click()
      const chooser = await choosing

      await chooser.setFiles(join(desktop, zipName))

      await page.getByText('确认导入', { exact: true }).click()
      const restored = page.getByText(
        new RegExp('^知识库已还原。导入前备份已保存到电脑桌面'),
      )

      await restored.waitFor()
      const previousBackup = (await restored.textContent()).split(' · ')[1]

      assert.equal(
        (await readFile(join(desktop, previousBackup)))
          .subarray(0, 4)
          .toString('hex'),
        '504b0304',
      )
    },
  )

  const recentSources = page.getByRole('region', { name: '最近资料' })
  const recentNotes = page.getByRole('region', { name: '最近整理' })
  const desktopSources = await recentSources.boundingBox()
  const desktopNotes = await recentNotes.boundingBox()

  assert.equal(desktopSources.y, desktopNotes.y)

  assert.ok(desktopSources.x + desktopSources.width < desktopNotes.x)

  await page.setViewportSize({ width: 390, height: 800 })

  await page.waitForFunction(() => {
    const overview = document.querySelector('.knowledge-overview')

    return (
      overview &&
      getComputedStyle(overview).gridTemplateColumns.split(' ').length === 1
    )
  })

  const [compactSources, compactNotes] = await page
    .locator('.knowledge-overview')
    .evaluate((overview) =>
      Array.from(overview.children, (column) => {
        const { x, y, height } = column.getBoundingClientRect()

        return { x, y, height }
      }),
    )

  assert.equal(compactSources.x, compactNotes.x)

  assert.ok(compactSources.y + compactSources.height < compactNotes.y)

  await page.setViewportSize({ width: 1060, height: 800 })

  const detail = page.locator('.knowledge-preview [role="dialog"]')
  const closeDetail = detail.getByLabel(new RegExp('^关闭'))

  /** 检查弹窗是否填满遮罩内留边后的高度。
   * @param dialog 预览或编辑弹窗。
   */
  async function verifyFullDialogHeight(dialog) {
    const { height, available } = await dialog.evaluate((element) => {
      const backdrop = element.parentElement
      const { paddingTop, paddingBottom } = getComputedStyle(backdrop)

      return {
        height: element.offsetHeight,
        available:
          backdrop.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom),
      }
    })

    assert.ok(Math.abs(height - available) <= 1, `${height}px of ${available}px`)
  }

  const previewFixture = {
    id: 'fixture-long-preview',
    title: '长资料预览',
    type: 'document',
    date: '2026-12-06',
    bytes: 1024,
  }
  const previewText =
    '## 第一段资料\n\n### 正文小节\n\n**一阶问题： **具体问题。\n\n' +
    '正文内容\n\n'.repeat(120) +
    '最后一段资料'

  entries.set(previewFixture.id, { ...previewFixture, text: previewText })

  responses['knowledge.status'].sources.push(previewFixture)

  await page.getByLabel('刷新知识库', { exact: true }).click()
  const recentPreview = recentSources.locator('.knowledge-source-title', {
    hasText: previewFixture.title,
  })

  await recentPreview.click()

  await detail.getByText(new RegExp('最后一段资料')).waitFor()

  assert.equal(await detail.getAttribute('aria-label'), previewFixture.title)

  assert.equal(await detail.locator('strong').first().innerText(), '一阶问题：')

  await page.locator('.knowledge-preview.shown').waitFor()

  await verifyFullDialogHeight(detail)

  const readingPane = detail.locator('.app-form-dialog-body')
  const backdrop = page.locator('.knowledge-preview .app-form-dialog-dismiss')
  const paneLayout = await readingPane.evaluate((element) => {
    const pane = element.getBoundingClientRect()
    const dialog = element.closest('[role="dialog"]')
    const panel = dialog.getBoundingClientRect()
    const prose = element.querySelector('.tiptap')
    const heading = prose.querySelector('h2').getBoundingClientRect()
    const subheading = prose.querySelector('h3').getBoundingClientRect()

    element.scrollTop = element.scrollHeight

    return {
      rightGap: panel.right - pane.right,
      bottomGap: panel.bottom - pane.bottom,
      headingGap: subheading.top - heading.bottom,
      innerScroll:
        prose.parentElement.scrollHeight - prose.parentElement.clientHeight,
      scrollTop: element.scrollTop,
      footer: Boolean(dialog.querySelector('.app-form-dialog-footer')),
    }
  })

  assert.ok(paneLayout.rightGap >= 0 && paneLayout.rightGap <= 2)

  assert.ok(paneLayout.bottomGap >= 14 && paneLayout.bottomGap <= 30)

  assert.ok(paneLayout.headingGap >= 10)

  assert.equal(paneLayout.innerScroll, 0)

  assert.equal(paneLayout.footer, false)

  assert.ok(paneLayout.scrollTop > 0)

  await closeDetail.click()

  await detail.waitFor({ state: 'hidden' })

  entries.set(previewFixture.id, {
    ...previewFixture,
    text: '## 短资料\n\n可读的正文。',
  })

  await recentPreview.click()

  await detail.getByText('可读的正文。').waitFor()

  await page.locator('.knowledge-preview.shown').waitFor()

  await verifyFullDialogHeight(detail)

  await page.keyboard.press('Escape')

  await detail.waitFor({ state: 'hidden' })

  entries.delete(previewFixture.id)

  responses['knowledge.status'].sources = responses[
    'knowledge.status'
  ].sources.filter(({ id }) => id !== previewFixture.id)

  await page.waitForURL((url) => url.hash === '#/pages/workspace/index')
  const area = page.locator('#workspace-sidebar .new-conversation-actions')
  const knowledge = area.getByRole('button', { name: '知识库', exact: true })

  assert.match(
    await knowledge.locator('.app-icon img').getAttribute('src'),
    new RegExp('knowledge\\.svg$'),
  )
  const newSession = area.getByLabel('新会话', { exact: true })
  const knowledgeBox = await knowledge.boundingBox()
  const sessionBox = await newSession.boundingBox()

  assert.equal(await knowledge.getAttribute('aria-pressed'), 'true')

  const [idleColor, selectedColor] = await knowledge.evaluate((element) => {
    const sample = document.createElement('span')

    element.append(sample)
    const colors = ['var(--surface-raised)', 'var(--theme-option-hover)'].map(
      (color) => {
        sample.style.backgroundColor = color

        return getComputedStyle(sample).backgroundColor
      },
    )

    sample.remove()

    return colors
  })
  const readKnowledgeBackground = () =>
    knowledge.evaluate((element) => getComputedStyle(element).backgroundColor)

  await page.mouse.move(0, 0)

  assert.equal(await readKnowledgeBackground(), selectedColor)

  await knowledge.hover()

  assert.equal(await readKnowledgeBackground(), selectedColor)

  await page.mouse.move(0, 0)

  assert.equal(await readKnowledgeBackground(), selectedColor)

  assert.equal((await knowledge.textContent()).trim(), '')

  assert.equal(await knowledge.locator('.app-icon').count(), 1)

  assert.ok(knowledgeBox.x >= sessionBox.x + sessionBox.width)

  assert.ok(
    Math.abs(
      knowledgeBox.y +
        knowledgeBox.height / 2 -
        sessionBox.y -
        sessionBox.height / 2,
    ) <= 1,
  )

  assert.ok(sessionBox.height <= 42)

  await knowledge.press('Enter')

  await page
    .locator('#workspace-sidebar')
    .getByText('测试项目', { exact: true })
    .waitFor()

  assert.equal(await knowledge.getAttribute('aria-pressed'), 'false')

  assert.equal(await readKnowledgeBackground(), idleColor)

  const newChat = area.locator('.new-chat').first()

  await newChat.hover()

  const conversationHover = await newChat.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  )

  await knowledge.hover()

  assert.equal(await readKnowledgeBackground(), conversationHover)

  assert.deepEqual(resumed, ['t2', 't1'])

  await knowledge.click()
  const knowledgePage = page.locator(
    '.knowledge-page:not(.knowledge-detail-content, .knowledge-detail-footer)',
  )
  const menu = page.locator('.workspace-feature-menu')
  const openSidebar = page.locator('.workspace-header .menu-toggle')
  const confirmDelete = page.getByRole('dialog', { name: '删除条目' })
  const groupName = '思维训练营 · 第一节：建立观察框架'
  const notePages = [
    ['知识与经验', 'knowledge'],
    ['项目与经历', 'work'],
    ['目标与复盘', 'goals'],
    ['年终总结', 'annualReview'],
  ]

  await t.test('资料导入共用 AI 排版和颜色工具栏', async () => {
    await menu.getByRole('button', { name: '资料库', exact: true }).click()

    await knowledgePage.getByText('导入资料', { exact: true }).click()

    const capture = knowledgePage.locator('.knowledge-capture-editor')
    const editor = capture.getByRole('textbox', { name: '资料内容' })
    const toolbar = capture.getByRole('group', { name: '正文格式' })

    await editor.fill('待整理的资料内容')

    await toolbar
      .getByRole('button', { name: 'AI 格式化', exact: true })
      .click()

    const loading = toolbar.getByRole('button', { name: '正在格式化…' })

    await loading.waitFor()

    assert.equal(await loading.isDisabled(), true)

    await toolbar.getByText('模型暂时不可用', { exact: true }).waitFor()

    assert.equal(await editor.innerText(), '待整理的资料内容')

    await toolbar.getByRole('button', { name: '重试 AI 格式化' }).click()

    await editor.getByRole('heading', { name: '资料重点' }).waitFor()

    assert.equal(importFormatAttempts, 2)

    assert.equal(await editor.getAttribute('contenteditable'), 'true')

    await editor.locator('p').click()

    await page.keyboard.press('Home')

    await page.keyboard.press('Shift+End')

    await toolbar.getByRole('button', { name: '字体颜色', exact: true }).click()

    await toolbar.getByRole('button', { name: '蓝色', exact: true }).click()

    await editor.locator('[data-text-color="#567fd7"]').waitFor()

    await toolbar
      .getByRole('button', { name: '文字背景色', exact: true })
      .click()

    await toolbar.getByRole('button', { name: '黄色', exact: true }).click()

    await editor.locator('[data-background-color="#d6b640"]').waitFor()

    if (process.env.CODER_NOTE_INSPECT) {
      await page.setViewportSize({ width: 390, height: 800 })

      await toolbar
        .getByRole('button', { name: '文字背景色', exact: true })
        .click()

      await capture.screenshot({
        path: join(tmpdir(), 'coder-rich-text-import.png'),
      })

      await page.setViewportSize({ width: 1060, height: 800 })
    }
  })

  await t.test('笔记排版可选择模型和思考档位，保存后仍可继续编辑', async () => {
    await menu.getByRole('button', { name: '笔记与复盘' }).click()

    await knowledgePage
      .getByRole('button', { name: '年终总结', exact: true })
      .click()

    await knowledgePage.getByText('新增条目', { exact: true }).click()

    const title = '笔记排版验证'
    const body = detail.getByRole('textbox', { name: '条目正文' })
    const toolbar = detail.getByRole('group', { name: '正文格式' })
    const attemptsBefore = formatAttempts

    await detail.getByRole('textbox', { name: '条目标题' }).fill(title)

    await body.fill('编辑后的条目正文')

    await toolbar.getByRole('button', { name: 'AI 格式化设置' }).click()
    const modelPicker = detail.getByRole('button', { name: '格式化模型' })
    const effortPicker = detail.getByRole('button', { name: '思考档位' })
    const generate = toolbar.getByRole('button', {
      name: 'AI 格式化',
      exact: true,
    })
    const beforeModel = await generate.boundingBox()
    const editorTop = (await toolbar.boundingBox()).y

    await modelPicker.click()

    await detail
      .getByRole('option', { name: 'GPT-6.2-Astra · Codex2' })
      .waitFor()

    assert.deepEqual(await generate.boundingBox(), beforeModel)

    assert.equal((await toolbar.boundingBox()).y, editorTop)

    await detail.getByRole('option', { name: 'GPT-6.2-Astra · Codex2' }).click()
    const beforeEffort = await generate.boundingBox()

    await effortPicker.click()
    const effortMenu = detail.getByRole('listbox', { name: '思考档位' })

    await effortMenu.waitFor()

    assert.deepEqual(await generate.boundingBox(), beforeEffort)

    await page.keyboard.press('Escape')

    await effortMenu.waitFor({ state: 'hidden' })

    assert.equal(await detail.isVisible(), true)

    await effortPicker.click()

    await detail.getByRole('option', { name: '高', exact: true }).click()

    await generate.click()

    const loading = toolbar.getByRole('button', { name: '正在格式化…' })

    await loading.waitFor()

    assert.equal(await loading.isDisabled(), true)

    await toolbar.getByText('模型暂时不可用', { exact: true }).waitFor()

    assert.match(await body.innerText(), new RegExp('编辑后的条目正文'))

    await toolbar.getByRole('button', { name: '重试 AI 格式化' }).click()

    await detail.getByRole('heading', { name: '年度回顾' }).waitFor()

    assert.equal(formatAttempts, attemptsBefore + 2)

    assert.equal(await body.getAttribute('contenteditable'), 'true')

    await detail.getByText('保存并关闭', { exact: true }).click()

    await detail.waitFor({ state: 'hidden' })

    const entry = knowledgePage
      .locator('.knowledge-entry')
      .filter({ hasText: title })

    await entry.click()

    await body.getByRole('heading', { name: '年度回顾' }).waitFor()

    await verifyFullDialogHeight(detail)

    await body.press('Control+End')

    await body.press('Enter')

    await page.keyboard.insertText('排版后继续记录')

    await detail.getByText('保存并关闭', { exact: true }).click()

    await detail.waitFor({ state: 'hidden' })

    assert.match(
      responses['knowledge.status'].documents[0].markdown,
      new RegExp('排版后继续记录'),
    )

    await knowledgePage
      .getByLabel('删除条目：' + title, { exact: true })
      .click()

    await confirmDelete.getByText('删除', { exact: true }).click()

    await entry.waitFor({ state: 'hidden' })
  })

  for (const width of [1060, 390]) {
    await page.setViewportSize({ width, height: 800 })

    for (const [label, category] of notePages) {
      if (width === 390) {
        await openSidebar.click()
      }

      await menu.getByRole('button', { name: '笔记与复盘' }).click()

      const categories = knowledgePage.getByRole('group', { name: '笔记分类' })
      const list = knowledgePage.getByRole('region', { name: '条目列表' })
      const categoryButton = categories.getByRole('button', { name: label })

      await categoryButton.click()

      assert.equal(await categoryButton.getAttribute('aria-pressed'), 'true')

      assert.equal(
        await categoryButton.evaluate(
          (button) => getComputedStyle(button).backgroundColor,
        ),
        'rgba(0, 0, 0, 0)',
      )
      const categoriesBox = await categories.boundingBox()
      const listBox = await list.boundingBox()

      assert.ok(categoriesBox.x + categoriesBox.width <= listBox.x)

      assert.ok(Math.abs(categoriesBox.y - listBox.y) <= 1)
      const heading = await knowledgePage
        .locator('.knowledge-heading')
        .boundingBox()
      const add = knowledgePage.getByText('新增条目', { exact: true })
      const addBox = await add.boundingBox()

      assert.ok(addBox.width < 120)

      assert.ok(
        addBox.x >= heading.x &&
          addBox.x + addBox.width < heading.x + heading.width,
      )

      const empty = knowledgePage.locator('.app-empty-state')

      await empty.getByText('暂无条目', { exact: true }).waitFor()
      const [emptyBox, emptyText] = await Promise.all([
        empty.boundingBox(),
        empty.locator('.app-empty-message').boundingBox(),
      ])
      const scrollBox = await page.locator('.knowledge-scroll').boundingBox()

      assert.ok(emptyBox.height >= 200)

      assert.ok(
        emptyBox.y + emptyBox.height >= scrollBox.y + scrollBox.height - 44,
      )

      assert.ok(
        Math.abs(
          emptyText.x + emptyText.width / 2 - emptyBox.x - emptyBox.width / 2,
        ) <= 1,
      )

      assert.ok(
        Math.abs(
          emptyText.y + emptyText.height / 2 - emptyBox.y - emptyBox.height / 2,
        ) <= 1,
      )

      await add.click()
      const title = detail.getByRole('textbox', { name: '条目标题' })
      const paragraphs = detail.locator('.tiptap[aria-label="条目正文"]')
      const body = paragraphs.first()
      const save = detail.getByText('保存并关闭', { exact: true })
      const group = detail.getByLabel('自定义分组', { exact: true })
      const toolbar = detail.getByRole('group', { name: '正文格式' })

      await verifyFullDialogHeight(detail)

      assert.equal(await save.getAttribute('disabled'), 'true')

      await title.fill(label)

      await group.fill(groupName)

      const withImage = category === 'knowledge'

      await body.fill('测试条目正文')

      if (withImage) {
        await body.press('End')
        const sample = await sharp(
          Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" width="150" height="30" viewBox="0 0 600 120">' +
              '<rect width="600" height="120" rx="12" fill="#ecefff"/>' +
              '<path d="M194 60h32m148 0h32" stroke="#6874a1" stroke-width="3"/>' +
              '<g fill="#ffffff"><rect x="38" y="32" width="150" height="56" rx="8"/><rect x="225" y="32" width="150" height="56" rx="8"/><rect x="412" y="32" width="150" height="56" rx="8"/></g>' +
              '<g fill="#2d3660" font-family="Arial, sans-serif" font-size="17" text-anchor="middle"><text x="113" y="66">Observe</text><text x="300" y="66">Reflect</text><text x="487" y="66">Apply</text></g></svg>',
          ),
        )
          .png()
          .toBuffer()
        const png = sample.toString('base64')

        if (width === 390) {
          await body.evaluate((element, encoded) => {
            const clipboardData = new DataTransfer()

            clipboardData.items.add(
              new File(
                [Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))],
                '截图.png',
                { type: 'image/png' },
              ),
            )

            element.dispatchEvent(
              new ClipboardEvent('paste', { bubbles: true, clipboardData }),
            )
          }, png)
        } else {
          const fileChooser = page.waitForEvent('filechooser')

          const addImage = toolbar.getByLabel('添加图片', { exact: true })

          await addImage.hover()

          await page
            .getByRole('tooltip')
            .filter({ hasText: '添加图片' })
            .waitFor()

          await addImage.click()

          await (
            await fileChooser
          ).setFiles({
            name: '截图.png',
            mimeType: 'image/png',
            buffer: Buffer.from(png, 'base64'),
          })
        }

        if (process.env.CODER_NOTE_INSPECT) {
          await page.waitForTimeout(700)

          console.log(
            'note',
            width,
            await detail.innerText(),
            await detail.locator('.attachment-card').count(),
          )

          await page.screenshot({
            path: join(tmpdir(), 'coder-note-editor-' + width + '.png'),
          })
        }

        const figure = body.locator('img[src]')

        await figure.waitFor()

        await figure.click()

        await body.press('ArrowRight')

        await page.keyboard.insertText('截图后的文字')

        await figure.click()

        await body.press('ArrowLeft')

        await page.keyboard.insertText('左侧补充')

        assert.equal(await paragraphs.count(), 1)

        assert.deepEqual(
          await figure.evaluate((image) => [
            image.previousSibling?.textContent,
            image.nextSibling?.textContent,
          ]),
          ['测试条目正文左侧补充', '截图后的文字'],
        )

        const [titleBox, groupBox, toolbarBox, bodyBox, imageBox, saveBox] =
          await Promise.all(
            [title, group, toolbar, body, figure, save].map((item) =>
              item.boundingBox(),
            ),
          )

        assert.ok(titleBox.width > groupBox.width)

        assert.ok(toolbarBox.y + toolbarBox.height <= bodyBox.y)

        assert.ok(
          imageBox.y >= bodyBox.y &&
            imageBox.y + imageBox.height <= bodyBox.y + bodyBox.height,
        )

        assert.ok(imageBox.width <= 360 && imageBox.height <= 240)

        assert.ok(saveBox.y >= imageBox.y + imageBox.height)

        assert.equal(
          await figure.evaluate(
            (element) => getComputedStyle(element).borderRadius,
          ),
          '6px',
        )

        const paper = detail.locator('.note-content')

        assert.ok(
          await paper.evaluate(
            (element) =>
              parseFloat(getComputedStyle(element).paddingLeft) >= 16,
          ),
        )

        await body.focus()

        assert.deepEqual(
          await body.evaluate((element) => {
            const style = getComputedStyle(element)

            return [style.borderTopWidth, style.outlineStyle]
          }),
          ['0px', 'none'],
        )
      }

      const savedStatus = detail.getByText('条目已保存', { exact: true })

      await savedStatus.waitFor()
      const [statusBox, actionBox] = await Promise.all([
        savedStatus.boundingBox(),
        save.boundingBox(),
      ])

      assert.ok(statusBox.x + statusBox.width < actionBox.x)

      assert.ok(
        Math.abs(
          statusBox.y +
            statusBox.height / 2 -
            actionBox.y -
            actionBox.height / 2,
        ) <= 1,
      )

      assert.equal(await detail.isVisible(), true)

      if (withImage) {
        await title.fill(label + ' · 快捷键')

        await page.evaluate(() => {
          window.__noteSavePrevented = false
          const checkSave = (event) => {
            if (event.ctrlKey && event.key.toLowerCase() === 's') {
              window.removeEventListener('keydown', checkSave, true)

              setTimeout(() => {
                window.__noteSavePrevented = event.defaultPrevented
              }, 0)
            }
          }

          window.addEventListener('keydown', checkSave, true)
        })

        await title.press('Control+s')

        await detail.getByText('条目已保存', { exact: true }).waitFor()

        assert.equal(
          await page.evaluate(() => window.__noteSavePrevented),
          true,
        )

        assert.equal(await detail.isVisible(), true)

        assert.equal(responses['knowledge.status'].documents.length, 1)

        assert.equal(
          responses['knowledge.status'].documents[0].title,
          label + ' · 快捷键',
        )

        assert.equal(
          responses['knowledge.status'].documents[0].images.length,
          1,
        )

        await title.fill(label)
      }

      await save.click()

      await detail.waitFor({ state: 'hidden' })

      await knowledgePage.getByText(groupName, { exact: true }).waitFor()

      await categories
        .getByRole('button', { name: '全部', exact: true })
        .click()
      const entryRow = list
        .locator('.knowledge-entry')
        .filter({ hasText: label })

      await entryRow.waitFor()

      const otherCategory =
        category === 'annualReview' ? '知识与经验' : '年终总结'

      await categories
        .getByRole('button', { name: otherCategory, exact: true })
        .click()

      await list.getByText('暂无条目', { exact: true }).waitFor()

      assert.equal(await entryRow.count(), 0)

      await categoryButton.click()

      if (withImage) {
        await add.click()
        const picker = detail.getByRole('button', { name: '选择分组' })

        await picker.click()

        await detail
          .getByRole('option', { name: '新建分组', exact: true })
          .click()
        const [pickerBox, inputBox] = await Promise.all([
          picker.boundingBox(),
          group.boundingBox(),
        ])

        assert.ok(pickerBox.x + pickerBox.width <= inputBox.x)

        assert.ok(Math.abs(pickerBox.y - inputBox.y) <= 2)

        await picker.click()

        await detail.getByRole('option', { name: groupName }).click()
        const selected = picker.locator('.select-label')

        assert.equal(await selected.innerText(), groupName)

        if (width === 390) {
          assert.deepEqual(
            await selected.evaluate((element) => {
              const style = getComputedStyle(element)

              return {
                overflow: element.scrollWidth > element.clientWidth,
                wrap: style.whiteSpace,
                display: style.textOverflow,
              }
            }),
            { overflow: true, wrap: 'nowrap', display: 'ellipsis' },
          )
        }

        await detail.getByLabel('关闭新增条目').click()

        await detail.waitFor({ state: 'hidden' })

        await entryRow.click()
        const rename = detail.getByRole('button', {
          name: '重命名分组：' + groupName,
        })
        const groupNameInput = detail.getByRole('textbox', { name: '分组名称' })
        const renamedGroup = '认知与表达'

        await picker.click()
        const beforeRename = await detail.locator('.note-group').boundingBox()

        await rename.click()

        await groupNameInput.waitFor()

        assert.equal(await groupNameInput.inputValue(), groupName)

        assert.equal(
          await groupNameInput.evaluate(
            (input) => input === document.activeElement,
          ),
          true,
        )
        const nameBox = await groupNameInput.boundingBox()

        assert.ok(Math.abs(nameBox.x - beforeRename.x) < 16)

        assert.ok(
          Math.abs(
            nameBox.y +
              nameBox.height / 2 -
              beforeRename.y -
              beforeRename.height / 2,
          ) <= 2,
        )

        await groupNameInput.fill('   ')

        await title.click()

        await picker.waitFor()

        assert.equal(
          await picker.locator('.select-label').innerText(),
          groupName,
        )

        await picker.click()

        await rename.click()

        await groupNameInput.fill(renamedGroup)

        await title.click()

        await picker.getByText(renamedGroup, { exact: true }).waitFor()

        await detail.getByLabel('关闭' + label).click()

        await detail.waitFor({ state: 'hidden' })

        await list.getByText(renamedGroup, { exact: true }).waitFor()
      }

      await knowledgePage
        .locator('.knowledge-entry')
        .filter({ hasText: label })
        .click()

      assert.equal(
        (await body.innerText()).trim(),
        withImage ? '测试条目正文左侧补充截图后的文字' : '测试条目正文',
      )

      if (withImage) {
        const figure = body.locator('img[src]')

        await figure.waitFor()

        assert.deepEqual(
          await figure.evaluate((image) => [
            image.previousSibling?.textContent,
            image.nextSibling?.textContent,
          ]),
          ['测试条目正文左侧补充', '截图后的文字'],
        )

        await body.focus()

        await body
          .locator('p')
          .first()
          .evaluate((element) => {
            const range = document.createRange()

            range.selectNodeContents(element.firstChild)
            const selection = window.getSelection()

            selection.removeAllRanges()

            selection.addRange(range)
          })

        await page.keyboard.insertText('编辑后的条目正文')

        await body
          .locator('p')
          .first()
          .evaluate((element) => {
            const range = document.createRange()

            range.selectNodeContents(element)

            range.collapse(false)
            const selection = window.getSelection()

            selection.removeAllRanges()

            selection.addRange(range)
          })

        await body.press('Enter')

        await page.keyboard.insertText('课程参考')

        await body
          .locator('p')
          .filter({ hasText: new RegExp('^课程参考$') })
          .evaluate((element) => {
            const range = document.createRange()

            range.selectNodeContents(element)
            const selection = window.getSelection()

            selection.removeAllRanges()

            selection.addRange(range)

            document.dispatchEvent(new Event('selectionchange'))
          })

        await toolbar.getByLabel('插入链接', { exact: true }).click()

        await detail.getByLabel('网页地址').fill('https://example.com/course')

        await detail.getByText('插入', { exact: true }).click()

        await body
          .getByRole('link', { name: '课程参考', exact: true })
          .waitFor()

        await body.press('End')

        await body.press('Enter')

        await toolbar.getByLabel('插入表格', { exact: true }).click()

        await body.locator('th').first().click()

        await page.keyboard.insertText('列 1')
      } else {
        await body.fill('编辑后的条目正文')
      }

      await detail.getByText('预览', { exact: true }).click()

      await body.getByText(new RegExp('^编辑后的条目正文')).waitFor()

      if (withImage) {
        const reference = detail.getByRole('link', { name: '课程参考' })

        await reference.waitFor()

        assert.equal(
          await reference.getAttribute('href'),
          'https://example.com/course',
        )

        await detail.getByRole('columnheader', { name: '列 1' }).waitFor()

        const paper = detail.locator('.app-form-dialog-body')
        const darkBackground = await paper.evaluate(
          (element) => getComputedStyle(element).backgroundColor,
        )

        if (process.env.CODER_NOTE_INSPECT) {
          await detail.screenshot({
            path: join(tmpdir(), 'coder-note-dark-' + width + '.png'),
          })
        }

        await page.emulateMedia({ colorScheme: 'light' })

        await page.waitForFunction((dark) => {
          const paper = document.querySelector(
            '.knowledge-note-dialog .app-form-dialog-body',
          )

          return paper && getComputedStyle(paper).backgroundColor !== dark
        }, darkBackground)

        await reference.waitFor()

        await body.locator('img[src]').waitFor()

        if (process.env.CODER_NOTE_INSPECT) {
          await detail.screenshot({
            path: join(tmpdir(), 'coder-note-light-' + width + '.png'),
          })
        }

        await page.emulateMedia({ colorScheme: 'dark' })
      }

      await save.click()

      await detail.waitFor({ state: 'hidden' })

      if (withImage) {
        await knowledgePage
          .locator('.knowledge-entry')
          .filter({ hasText: label })
          .click()

        await detail.getByText('预览', { exact: true }).click()

        await detail.getByRole('link', { name: '课程参考' }).waitFor()

        await detail.getByRole('columnheader', { name: '列 1' }).waitFor()

        await body.locator('img[src]').waitFor()

        await detail.getByText('继续编辑', { exact: true }).click()

        const image = body.locator('img[src]')
        const textBeforeRemoval = await body.textContent()

        assert.match(textBeforeRemoval, new RegExp('编辑后的条目正文'))

        assert.match(textBeforeRemoval, new RegExp('截图后的文字'))

        await image.click()

        await toolbar.getByLabel('移除图片', { exact: true }).click()

        await image.waitFor({ state: 'detached' })

        assert.equal(await body.textContent(), textBeforeRemoval)

        await detail.getByText('条目已保存', { exact: true }).waitFor()

        assert.equal(
          responses['knowledge.status'].documents[0].images.length,
          0,
        )

        await toolbar.getByLabel('撤销', { exact: true }).click()

        await image.waitFor()

        await detail.getByText('条目已保存', { exact: true }).waitFor()

        assert.equal(
          responses['knowledge.status'].documents[0].images.length,
          1,
        )

        await image.click()

        await toolbar.getByLabel('移除图片', { exact: true }).click()

        await save.click()

        await detail.waitFor({ state: 'hidden' })

        await knowledgePage
          .locator('.knowledge-entry')
          .filter({ hasText: label })
          .click()

        assert.equal(await body.locator('img[src]').count(), 0)

        await detail.getByLabel('关闭' + label).click()

        await detail.waitFor({ state: 'hidden' })
      }

      const removeFromList = knowledgePage.getByLabel('删除条目：' + label, {
        exact: true,
      })

      await removeFromList.click()

      await confirmDelete.getByText('取消', { exact: true }).click()

      await confirmDelete.waitFor({ state: 'hidden' })

      if (category === 'work') {
        await knowledgePage.getByText('删除全部', { exact: true }).click()
        const bulk = page.getByRole('dialog', { name: '删除全部条目' })

        await bulk
          .getByText(
            '确定删除「项目与经历」中的全部 1 条笔记？删除后无法恢复。',
          )
          .waitFor()

        await bulk.getByText('删除', { exact: true }).click()
      } else {
        await removeFromList.click()

        if (withImage) {
          failDeletion = true

          await confirmDelete.getByText('删除', { exact: true }).click()

          await knowledgePage
            .getByText('临时无法删除条目', { exact: true })
            .waitFor()

          await removeFromList.click()
        }

        await confirmDelete.getByText('删除', { exact: true }).click()
      }

      await knowledgePage.getByText('暂无条目', { exact: true }).waitFor()
    }
  }

  await openSidebar.click()

  await menu.getByRole('button', { name: '资料库', exact: true }).click()

  const filterSources = knowledgePage.getByRole('button', {
    name: '筛选资料类别',
  })
  const sourceCategories = knowledgePage.getByRole('listbox', {
    name: '筛选资料类别',
  })

  await filterSources.click()

  await sourceCategories
    .getByRole('option', { name: '会话内容', exact: true })
    .click()

  await knowledgePage.getByText('发布前看什么？', { exact: true }).waitFor()

  await filterSources.click()

  await sourceCategories
    .getByRole('option', { name: '全部类别', exact: true })
    .click()

  await knowledgePage.getByText('导入资料', { exact: true }).click()

  const saveSource = knowledgePage.getByText('保存资料', { exact: true })

  assert.equal(
    await knowledgePage.getByLabel('资料日期', { exact: true }).count(),
    0,
  )

  assert.equal(
    await knowledgePage.getByLabel('原文链接', { exact: true }).count(),
    0,
  )

  assert.equal(await saveSource.getAttribute('disabled'), 'true')

  await knowledgePage
    .locator('.knowledge-textarea textarea')
    .fill('日期选择测试\n测试资料正文')

  await saveSource.click()

  await detail.getByText('资料已保存 · 可检索正文', { exact: true }).waitFor()

  assert.match(
    knowledgeWrites.get('knowledge.import').date,
    new RegExp('^\\d{4}-\\d{2}-\\d{2}$'),
  )

  assert.equal(knowledgeWrites.get('knowledge.import').title, '日期选择测试')

  await closeDetail.click()

  await openSidebar.click()

  await menu.getByRole('button', { name: '知识库设置', exact: true }).click()
  const summaryTime = knowledgePage.getByLabel('总结时间', { exact: true })
  const saveSettings = knowledgePage.getByText('保存设置', { exact: true })

  assert.equal(await summaryTime.getAttribute('type'), 'time')

  assert.equal(await summaryTime.inputValue(), '21:00')

  await summaryTime.fill('')

  assert.equal(await saveSettings.getAttribute('disabled'), 'true')

  await summaryTime.fill('08:35')

  await saveSettings.click()

  await knowledgePage.getByText('知识库设置已保存', { exact: true }).waitFor()

  assert.equal(knowledgeWrites.get('knowledge.configure')?.dailyTime, '08:35')

  await openSidebar.click()

  await menu.getByRole('button', { name: '个人画像', exact: true }).click()

  await page.getByText('画像依据分布', { exact: true }).waitFor()

  await page.getByRole('img', { name: new RegExp('判断力 0 份') }).waitFor()

  const chatText = '小周：我们先验证交付时间。\n同事：周五可以交付。'

  /** Choose a source category in the import form.
   * @param name Displayed library category.
   */
  async function chooseImportCategory(name) {
    await knowledgePage
      .getByRole('button', { name: '选择分类', exact: true })
      .click()

    await knowledgePage.getByRole('option', { name, exact: true }).click()
  }

  await chooseImportCategory('微信、聊天或访谈')

  await knowledgePage
    .getByLabel('我在记录中的昵称', { exact: true })
    .fill('小周')

  await knowledgePage.locator('.knowledge-textarea textarea').fill(chatText)

  await knowledgePage.getByText('保存并选择分析资料', { exact: true }).click()

  const chatPrivacy = page.getByRole('dialog', { name: '保存聊天记录前确认' })

  await chatPrivacy.getByText(new RegExp('先遮去手机号、地址、账号')).waitFor()

  await chatPrivacy.getByText('取消', { exact: true }).click()

  assert.notEqual(knowledgeWrites.get('knowledge.import')?.type, 'conversation')

  await knowledgePage.getByText('保存并选择分析资料', { exact: true }).click()

  await chatPrivacy.getByText('确认保存', { exact: true }).click()

  const analysisScope = knowledgePage.getByRole('group', {
    name: '画像资料范围',
  })

  await analysisScope
    .getByRole('button', { name: '全部资料', exact: true })
    .waitFor()

  assert.equal(
    await analysisScope
      .getByRole('button', { name: '全部资料', exact: true })
      .getAttribute('aria-pressed'),
    'true',
  )

  await analysisScope
    .getByRole('button', { name: '手动选择', exact: true })
    .click()

  const chatCheckbox = knowledgePage.getByRole('checkbox', {
    name: '小周：我们先验证交付时间。',
    exact: true,
  })

  await chatCheckbox.waitFor()

  assert.equal(await chatCheckbox.getAttribute('aria-checked'), 'true')

  assert.equal(knowledgeWrites.get('knowledge.import').text, chatText)

  assert.equal(knowledgeWrites.get('knowledge.import').selfSpeaker, '小周')

  assert.equal(knowledgeWrites.get('knowledge.import').type, 'conversation')

  await knowledgePage.getByText('收录素材', { exact: true }).click()

  responses['knowledge.status'].analysis = {
    id: 'profile-judgment',
    status: 'ready',
    modelId: 'api-fixture',
    findings: [
      {
        category: 'reasoning',
        markdown: '比较了两种交付方案后选择先做小规模验证。',
        sources: [firstSource, firstSource],
      },
    ],
    sourceIds: [firstSource],
    questions: [],
  }
  const careerReport = {
    id: 'fixture/careerPlan',
    title: '职业规划',
    category: 'careerPlan',
    date: '2026-12-06',
  }
  const personaReport = {
    id: 'fixture/persona-core',
    title: '思考与决策指南',
    category: 'persona-core',
    date: '2026-12-06',
  }
  const guide = '# 思考与决策指南\n\n先用低成本试验验证关键假设。'

  responses['knowledge.status'].documents.push(careerReport, personaReport)

  entries.set(careerReport.id, {
    ...careerReport,
    markdown: '先验证目标岗位的日常职责。',
  })

  entries.set(personaReport.id, { ...personaReport, markdown: guide })

  await knowledgePage.getByLabel('刷新知识库').click()

  await page.getByRole('img', { name: new RegExp('判断力 1 份') }).waitFor()

  await page.waitForFunction(() =>
    [...document.querySelectorAll('.profile-radar-image img')].some(
      (img) => img.complete && img.naturalWidth > 0,
    ),
  )

  await page
    .locator('.profile-observation')
    .getByText(new RegExp('比较了两种交付方案'))
    .waitFor()

  assert.equal(
    await page
      .locator('.profile-citation')
      .evaluate((element) => getComputedStyle(element).borderRadius),
    '0px',
  )

  await page.setViewportSize({ width: 1600, height: 900 })

  await page.waitForFunction(() => {
    const layout = document.querySelector('.knowledge-profile-layout')
    const form = layout
      ?.querySelector('.knowledge-page')
      ?.getBoundingClientRect()
    const chart = layout
      ?.querySelector('.profile-radar')
      ?.getBoundingClientRect()

    return form && chart && chart.left >= form.right - 1
  })

  await page.setViewportSize({ width: 390, height: 800 })

  await page.waitForFunction(() => {
    const layout = document.querySelector('.knowledge-profile-layout')
    const form = layout
      ?.querySelector('.knowledge-page')
      ?.getBoundingClientRect()
    const chart = layout
      ?.querySelector('.profile-radar')
      ?.getBoundingClientRect()

    return form && chart && chart.top >= form.bottom - 1
  })

  await openSidebar.click()

  await menu.getByRole('button', { name: '知识库首页', exact: true }).click()

  await openSidebar.click()

  await menu.getByRole('button', { name: '个人画像', exact: true }).click()

  const personaDocument = knowledgePage.locator('.persona-document')

  await personaDocument
    .getByText('先用低成本试验验证关键假设。', { exact: true })
    .waitFor()

  const generatePersona = knowledgePage.getByText(
    '生成画像和 persona-core.md',
    { exact: true },
  )

  await generatePersona.waitFor()

  const profileNotice = knowledgePage.locator('.persona-result-notice')
  const noticeBox = await profileNotice.boundingBox()
  const generateBox = await generatePersona.boundingBox()

  assert.ok(noticeBox.x + noticeBox.width <= generateBox.x)

  assert.ok(
    Math.abs(
      noticeBox.y +
        noticeBox.height / 2 -
        generateBox.y -
        generateBox.height / 2,
    ) < 1,
  )

  assert.equal(
    await profileNotice.evaluate(
      (notice) => getComputedStyle(notice).fontWeight,
    ),
    '700',
  )

  assert.ok(
    await generatePersona.evaluate((button) => {
      const page = button.closest('.knowledge-page')
      const pageBox = page.getBoundingClientRect()
      const buttonBox = button.getBoundingClientRect()
      const padding = parseFloat(getComputedStyle(page).paddingRight)

      return (
        buttonBox.width < pageBox.width - padding * 2 &&
        Math.abs(buttonBox.right - (pageBox.right - padding)) < 1
      )
    }),
  )

  assert.equal(
    await knowledgePage
      .getByRole('button', { name: '画像结果', exact: true })
      .getAttribute('aria-pressed'),
    'true',
  )

  const career = knowledgePage
    .locator('.knowledge-entry')
    .filter({ hasText: '职业规划' })

  assert.ok(
    (await personaDocument.boundingBox()).y < (await career.boundingBox()).y,
  )

  const [personaDownload] = await Promise.all([
    page.waitForEvent('download'),
    knowledgePage.getByText('导出 persona-core.md', { exact: true }).click(),
  ])

  assert.equal(personaDownload.suggestedFilename(), 'persona-core.md')

  assert.equal(await readFile(await personaDownload.path(), 'utf8'), guide)

  await career.click()

  await detail
    .getByText('先验证目标岗位的日常职责。', { exact: true })
    .waitFor()

  await closeDetail.click()

  responses['knowledge.status'].analysis = null

  await knowledgePage.getByLabel('刷新知识库').click()

  await knowledgePage.getByText('分析', { exact: true }).click()

  await knowledgePage
    .getByRole('button', { name: '手动选择', exact: true })
    .click()

  await knowledgePage.getByRole('button', { name: new RegExp('^分析模型 ·') }).click()
  const choices = knowledgePage.getByRole('dialog', { name: '分析模型' })

  const modelBounds = await choices.boundingBox()

  assert.ok(modelBounds.y > 56 && modelBounds.y + modelBounds.height <= 800)

  assert.deepEqual(
    (await choices.locator('.model-option').allTextContents()).map((text) =>
      text.trim(),
    ),
    [
      'GPT-6.2-Sol · Codex2',
      'GPT-6.2-Astra · Codex2',
      'API 模型接入',
      'GPT-6.1-Sol · Codex',
    ],
  )

  await choices.getByRole('button', { name: 'GPT-6.2-Astra · Codex2' }).click()

  const strength = choices.locator('.effort-slider')

  await strength.press('End')

  assert.equal(await strength.getAttribute('aria-valuetext'), '极高')

  await strength.press('Escape')

  const startAnalysis = knowledgePage.getByText('开始分析', { exact: true })

  assert.equal(await startAnalysis.getAttribute('disabled'), 'true')

  const analysisList = knowledgePage.locator('.knowledge-analysis-sources')
  const previouslySelected = await analysisList
    .getByRole('checkbox', { checked: true })
    .first()
    .getAttribute('aria-label')

  await knowledgePage.getByRole('button', { name: '全选', exact: true }).click()

  assert.equal(
    await analysisList.getByRole('checkbox', { checked: false }).count(),
    0,
  )

  await knowledgePage.getByRole('button', { name: '清空', exact: true }).click()

  assert.equal(
    await analysisList.getByRole('checkbox', { checked: true }).count(),
    0,
  )

  await analysisList
    .getByRole('checkbox', { name: previouslySelected, exact: true })
    .click()

  await chatCheckbox.press('Space')

  await knowledgePage.getByText('开始分析', { exact: true }).click()

  assert.deepEqual(knowledgeWrites.get('knowledge.analyze'), {
    sourceIds: [
      firstSource,
      [...entries.values()].find((entry) => entry.selfSpeaker === '小周').id,
    ],
    modelId: 'cli:codex2:gpt-6.2-astra',
    effort: 'xhigh',
  })

  await openSidebar.click()

  await menu.getByRole('button', { name: '资料库', exact: true }).click()

  await knowledgePage.getByText('导入资料', { exact: true }).click()

  const importCategory = knowledgePage.getByRole('button', {
    name: '选择分类',
    exact: true,
  })

  await importCategory.click()
  const importOptions = knowledgePage.getByRole('listbox', {
    name: '选择分类',
    exact: true,
  })

  for (const label of ['判断原则与取舍', '过往判断案例', '个人习惯与工作流']) {
    assert.equal(
      await importOptions
        .getByRole('option', { name: label, exact: true })
        .count(),
      1,
    )
  }

  assert.equal(
    await importOptions
      .getByRole('option', { name: '影视', exact: true })
      .count(),
    1,
  )

  assert.equal(
    await importOptions
      .getByRole('option', { name: '自我评价', exact: true })
      .count(),
    1,
  )

  await importOptions
    .getByRole('option', { name: '目标与计划', exact: true })
    .click()

  await knowledgePage
    .getByLabel('资料正文', { exact: true })
    .locator('textarea')
    .fill('本周验证日程安排')

  await knowledgePage.getByText('保存资料', { exact: true }).click()

  await detail.waitFor()

  assert.equal(knowledgeWrites.get('knowledge.import').type, 'goal')

  assert.match(await filterSources.innerText(), new RegExp('目标与计划'))

  await closeDetail.click()

  await knowledgePage
    .locator('.knowledge-source-row')
    .filter({ hasText: '本周验证日程安排' })
    .getByText(new RegExp('目标与计划'))
    .waitFor()

  await knowledgePage.getByText('导入资料', { exact: true }).click()

  assert.match(await importCategory.innerText(), new RegExp('目标与计划'))

  await chooseImportCategory('微信、聊天或访谈')

  await knowledgePage.getByText('选择聊天记录文件', { exact: true }).waitFor()

  await chooseImportCategory('影视')

  await knowledgePage
    .getByLabel('资料正文', { exact: true })
    .locator('textarea')
    .fill('无需笔记的影视资料')

  await knowledgePage.getByText('保存资料', { exact: true }).click()

  await detail
    .getByText('资料已保存 · 可分析作品信息', { exact: true })
    .waitFor()

  assert.equal(knowledgeWrites.get('knowledge.import').type, 'film')

  assert.equal(knowledgeWrites.get('knowledge.import').text, '')

  const sourcePreview = detail

  const sourceViewport = page.viewportSize()

  await page.setViewportSize({ width: 1280, height: 1000 })

  await sourcePreview.getByText('编辑资料', { exact: true }).click()

  await verifyFullDialogHeight(sourcePreview)

  const saveGap = await sourcePreview
    .locator('.knowledge-capture-actions')
    .evaluate((actions) => {
      const body = actions.closest('.app-form-dialog-body')

      return (
        body.getBoundingClientRect().bottom -
        actions.getBoundingClientRect().bottom
      )
    })

  assert.ok(saveGap >= 0 && saveGap <= 8, `保存区下方留白 ${saveGap}px`)

  await page.setViewportSize(sourceViewport)

  await sourcePreview
    .getByLabel('作品名', { exact: true })
    .fill('修改后的影视标题')

  await sourcePreview
    .locator('.knowledge-textarea textarea')
    .fill('后来补充的看法')

  await sourcePreview.getByText('保存修改', { exact: true }).click()

  await sourcePreview.getByText('后来补充的看法', { exact: true }).waitFor()

  assert.equal(
    knowledgeWrites.get('knowledge.editSource').title,
    '修改后的影视标题',
  )

  await closeDetail.click()

  await filterSources.click()

  await sourceCategories
    .getByRole('option', { name: '全部类别', exact: true })
    .click()

  const filmRow = knowledgePage
    .locator('.knowledge-source-row')
    .filter({ hasText: '修改后的影视标题' })
  const filmTitle = filmRow.locator('.knowledge-source-title')

  await filmTitle.click()

  await detail.getByText('后来补充的看法', { exact: true }).waitFor()

  await backdrop.click({ position: { x: 5, y: 5 } })

  await detail.waitFor({ state: 'hidden' })

  await filmTitle.hover()

  assert.equal(
    await filmTitle.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    ),
    'rgba(0, 0, 0, 0)',
  )

  await filmRow.locator('.knowledge-source-delete').click()

  const deleteSourceDialog = page.getByRole('dialog', { name: '删除资料' })

  await deleteSourceDialog.getByText('删除', { exact: true }).click()

  await knowledgePage.getByText('资料已删除', { exact: true }).waitFor()

  assert.ok(knowledgeWrites.get('knowledge.deleteSource').id)

  await filterSources.click()

  await sourceCategories
    .getByRole('option', { name: '全部类别', exact: true })
    .click()

  await knowledgePage.getByText('导入资料', { exact: true }).click()

  await knowledgePage
    .getByLabel('资料正文', { exact: true })
    .locator('textarea')
    .fill('【沟通练习】 https://b23.tv/test')

  await knowledgePage.getByText('保存资料', { exact: true }).click()

  await detail
    .getByText('资料已保存 · 可分析作品信息', { exact: true })
    .waitFor()

  assert.equal(knowledgeWrites.get('knowledge.import').type, 'video')

  assert.equal(
    knowledgeWrites.get('knowledge.import').url,
    'https://b23.tv/test',
  )

  await detail.getByText('记下新心得', { exact: true }).click()

  await detail
    .getByLabel('新心得', { exact: true })
    .locator('textarea')
    .fill('开会时试了一次，先复述对方的观点。')

  await detail.getByText('保存心得', { exact: true }).click()

  await detail.getByText('心得已保存', { exact: true }).waitFor()

  await detail.getByText(new RegExp('最初收录 · 沟通练习')).click()

  await detail.getByText(new RegExp('后续心得 · 沟通练习')).waitFor()

  assert.equal(
    knowledgeWrites.get('knowledge.import').reflectionOf,
    responses['knowledge.status'].sources.find(
      (item) => item.url === 'https://b23.tv/test',
    ).id,
  )

  await closeDetail.click()

  await filterSources.click()

  await sourceCategories
    .getByRole('option', { name: '全部类别', exact: true })
    .click()

  await knowledgePage.getByText('导入资料', { exact: true }).click()
  const original = Buffer.from([0, 254, 128, 19])
  const chooser = page.waitForEvent('filechooser')

  await knowledgePage.getByText('上传文件', { exact: true }).click()

  await (
    await chooser
  ).setFiles({
    name: '现场录音.mp3',
    mimeType: 'audio/mpeg',
    buffer: original,
  })

  await knowledgePage.getByText('保存资料', { exact: true }).click()
  const download = page.waitForEvent('download')

  await detail.getByText(new RegExp('下载原件')).click()

  assert.equal((await download).suggestedFilename(), '现场录音.mp3')

  assert.deepEqual(Buffer.from(sentOriginal, 'base64'), original)

  assert.equal(entries.get('fixture-file').type, 'document')

  await closeDetail.click()

  const agentSettings = page.getByRole('dialog', { name: '设置', exact: true })
  const agentInstructions = '把结论整理成三条复盘要点。'
  const companion = await browser.newPage({
    viewport: { width: 390, height: 800 },
  })
  const companionUrl = new URL(origin)
  const companionOptions = new URLSearchParams({
    desktopPet: 'settings',
    localSetup: JSON.stringify({
      port: server.address().port,
      token: 'fixture-only',
    }),
  })

  companionUrl.hash = '/pages/workspace/index?' + companionOptions.toString()

  await companion.goto(companionUrl.href)
  const companionSettings = companion.getByRole('dialog', {
    name: '设置',
    exact: true,
  })

  await companionSettings
    .locator('.settings-category[aria-label="智能体"]')
    .click()

  await companionSettings.getByText('AI全栈', { exact: true }).waitFor()

  await page.getByRole('button', { name: '打开设置', exact: true }).click()

  await agentSettings.locator('.settings-category[aria-label="智能体"]').click()

  await agentSettings.getByLabel('新增智能体').click()

  await agentSettings
    .getByRole('textbox', { name: '智能体名称' })
    .fill('复盘助手')

  await agentSettings.getByText('添加', { exact: true }).click()

  await agentSettings
    .locator('.instructions-input textarea')
    .fill(agentInstructions)

  await agentSettings.getByText('保存设置', { exact: true }).click()

  await agentSettings.waitFor({ state: 'hidden' })

  await t.test('两个客户端共享智能体，编辑后另一端即时收到', async () => {
    const button = companionSettings.locator(
      '.prompt-category-item[title="复盘助手"]',
    )

    assert.equal(
      promptLibrary
        .read()
        .library?.categories.find(({ name }) => name === '复盘助手')
        ?.instructions,
      agentInstructions,
    )

    await button.click()

    await companion.waitForFunction(
      (instructions) =>
        document.querySelector('.instructions-input textarea')?.value ===
        instructions,
      agentInstructions,
    )

    await companion.close()
  })

  await openSidebar.click()

  await menu.getByRole('button', { name: '资料库', exact: true }).click()

  await knowledgePage.getByText('打开资料目录', { exact: true }).click()

  await knowledgePage
    .getByText('已在电脑打开资料目录', { exact: true })
    .waitFor()

  assert.equal(knowledgeWrites.get('knowledge.openSourcesDirectory'), true)

  const addProjectFolder = knowledgePage.getByText('添加项目文件夹', {
    exact: true,
  })
  const category = knowledgePage.getByRole('button', { name: '筛选资料类别' })

  assert.equal(await addProjectFolder.count(), 0)

  await category.click()

  await knowledgePage.getByRole('option', { name: '项目', exact: true }).click()

  await addProjectFolder.click()
  const folder = detail.getByLabel('项目文件夹')

  await folder.getByText('验收单.docx', { exact: true }).waitFor()

  assert.equal(
    knowledgeWrites.get('knowledge.folderAdd').confirmedBytes,
    undefined,
  )

  await folder.getByText('在电脑上打开', { exact: true }).click()

  assert.deepEqual(knowledgeWrites.get('knowledge.folderOpen'), {
    id: 'fixture-folder',
    path: '验收单.docx',
  })

  await closeDetail.click()

  await openSidebar.click()

  await menu.getByRole('button', { name: '知识库首页', exact: true }).click()

  await knowledgePage.getByText('添加资料', { exact: true }).click()
  const analyzeDirectory = knowledgePage.getByText('选择目录生成画像资料', {
    exact: true,
  })

  assert.equal(await analyzeDirectory.count(), 0)

  await chooseImportCategory('微信、聊天或访谈')

  assert.equal(await addProjectFolder.count(), 0)

  responses['directory.select'] = { path: chatExport }

  await analyzeDirectory.click()
  const chatDirectoryDialog = page.getByRole('dialog', {
    name: '分析聊天目录前确认',
  })
  const confirmDirectory = chatDirectoryDialog.getByText('确认并分析', {
    exact: true,
  })

  const cancelDirectory = chatDirectoryDialog.getByText('取消', { exact: true })
  const modelSelector = chatDirectoryDialog.getByRole('button', {
    name: '分析模型',
    exact: true,
  })
  const modelList = chatDirectoryDialog.getByRole('listbox', {
    name: '分析模型',
  })
  const disclosure = chatDirectoryDialog.getByText(new RegExp('发送给所选模型'))

  await disclosure.waitFor()

  assert.equal(await confirmDirectory.getAttribute('disabled'), 'true')

  await page.setViewportSize({ width: 752, height: 482 })

  await modelSelector.click()

  await modelList.waitFor()

  assert.ok((await chatDirectoryDialog.boundingBox()).width > 480)

  // 展开的模型列表应位于提示文字之前，且两颗按钮始终同排。
  for (const width of [752, 360]) {
    await page.setViewportSize({ width, height: 482 })
    const listBox = await modelList.boundingBox()
    const disclosureBox = await disclosure.boundingBox()
    const cancelBox = await cancelDirectory.boundingBox()
    const confirmBox = await confirmDirectory.boundingBox()

    assert.ok(listBox.y + listBox.height <= disclosureBox.y)

    assert.ok(cancelBox.x + cancelBox.width <= confirmBox.x)

    assert.equal(cancelBox.y, confirmBox.y)

    assert.ok(confirmBox.x + confirmBox.width <= width)

    assert.ok(confirmBox.y + confirmBox.height <= 482)
  }

  await cancelDirectory.click()

  assert.equal(knowledgeWrites.has('knowledge.chatFolderAnalyze'), false)

  await analyzeDirectory.click()

  await chatDirectoryDialog
    .getByLabel('我在记录中的昵称', { exact: true })
    .fill('小周')

  await modelSelector.click()

  await chatDirectoryDialog
    .getByRole('option', { name: 'API 模型接入', exact: true })
    .click()

  await confirmDirectory.click()

  await page.setViewportSize({ width: 1060, height: 800 })

  await knowledgePage
    .getByText('聊天画像资料已保存到 .coder', { exact: true })
    .waitFor()

  assert.deepEqual(knowledgeWrites.get('knowledge.chatFolderAnalyze'), {
    path: chatExport,
    selfSpeaker: '小周',
    modelId: 'api-fixture',
    confirmed: true,
  })

  await knowledgePage.getByText('查看画像资料', { exact: true }).click()
  const chatSummary = detail

  await chatSummary.getByText('决策观察', { exact: true }).waitFor()

  await chatSummary
    .getByText('小周会先通过验证确认交付方案。', { exact: true })
    .waitFor()

  assert.equal(
    await chatSummary.getByText('打开目录', { exact: true }).count(),
    0,
  )

  await closeDetail.click()

  responses['directory.select'] = { path: 'D:\\大项目' }

  await page.setViewportSize({ width: 1060, height: 800 })

  await knowledge.click()
  const composerDraft = page
    .locator('.composer-input textarea, textarea.composer-input')
    .filter({ visible: true })
    .first()

  await verifyComposerFocus(page.locator('.composer'), composerDraft)

  await composerDraft.fill('保留这段草稿')

  await page.setViewportSize({ width: 1060, height: 800 })
  const fullAccess = page.getByLabel('会话权限：完全访问', { exact: true })

  await fullAccess.locator('.permission-caption').waitFor()
  const warningColors = await fullAccess.evaluate((element) => {
    const sample = document.createElement('span')

    sample.style.color = 'var(--toast-warning-text)'

    element.append(sample)
    const warning = getComputedStyle(sample).color

    sample.remove()

    return {
      warning,
      text: getComputedStyle(element.querySelector('.permission-caption'))
        .color,
      icon: getComputedStyle(element.querySelector('.permission-shield'))
        .backgroundColor,
    }
  })

  assert.equal(warningColors.text, warningColors.warning)

  assert.equal(warningColors.icon, warningColors.warning)

  await page.setViewportSize({ width: 390, height: 800 })
  const scopeTrigger = page.getByRole('button', { name: new RegExp('会话知识库 ·') })

  await page.locator('.knowledge-scope-icon-only').waitFor()

  assert.equal((await scopeTrigger.textContent()).trim(), '')

  assert.equal(await scopeTrigger.locator('.scope-book-icon').count(), 1)
  const scopeDialog = page.getByRole('dialog', { name: '会话知识库' })
  const folderOption = scopeDialog.getByRole('checkbox', { name: '大项目' })
  const notesOption = scopeDialog.getByRole('checkbox', { name: '知识与经验' })
  const chatOption = scopeDialog.getByRole('checkbox', { name: '会话内容' })
  const libraryOption = scopeDialog.getByRole('checkbox', {
    name: '资料库',
    exact: true,
  })
  const capturedOption = scopeDialog.getByRole('checkbox', {
    name: '收录资料',
    exact: true,
  })

  const inactiveScopeColor = await scopeTrigger.evaluate(
    (element) => getComputedStyle(element).color,
  )

  await page.getByRole('button', { name: '会话知识库 · 未启用' }).click()

  await scopeDialog.getByText('本会话不查阅知识库', { exact: true }).waitFor()

  const scopeBox = await scopeDialog.boundingBox()
  const saveScopeBox = await scopeDialog
    .getByText('保存范围', { exact: true })
    .boundingBox()

  assert.ok(scopeBox.x >= 0 && scopeBox.x + scopeBox.width <= 390)

  assert.ok(saveScopeBox.y + saveScopeBox.height <= 800)

  assert.equal(await folderOption.getAttribute('aria-checked'), 'false')

  assert.equal(await notesOption.getAttribute('aria-checked'), 'false')

  assert.equal(await chatOption.getAttribute('aria-checked'), 'false')

  const expandCaptured = scopeDialog.getByRole('button', {
    name: '展开收录资料',
    exact: true,
  })

  for (const control of [libraryOption, capturedOption, expandCaptured]) {
    await control.hover()

    assert.deepEqual(
      await control.evaluate((element) => {
        const style = getComputedStyle(element)

        return [style.borderRadius, style.backgroundColor]
      }),
      ['0px', 'rgba(0, 0, 0, 0)'],
    )
  }

  for (const option of [libraryOption, capturedOption]) {
    assert.ok(
      await option
        .locator('.checkbox-mark')
        .evaluate(
          (element) =>
            parseFloat(getComputedStyle(element).borderTopLeftRadius) > 0,
        ),
    )
  }

  assert.equal(await expandCaptured.getAttribute('data-tooltip'), '')

  await expandCaptured.click()
  const filmOption = scopeDialog.getByRole('checkbox', {
    name: '影视',
    exact: true,
  })

  const [headingLabel, chatLabel, capturedLabel, filmLabel] = await Promise.all(
    [libraryOption, chatOption, capturedOption, filmOption].map((option) =>
      option.locator('uni-text').first().boundingBox(),
    ),
  )

  assert.ok(chatLabel.x - headingLabel.x >= 28)

  assert.ok(filmLabel.x - capturedLabel.x >= 16)

  await filmOption.click()

  assert.equal(await libraryOption.getAttribute('aria-checked'), 'mixed')

  assert.equal(await capturedOption.getAttribute('aria-checked'), 'mixed')

  await capturedOption.click()

  assert.equal(await filmOption.getAttribute('aria-checked'), 'true')

  await capturedOption.click()

  assert.equal(await filmOption.getAttribute('aria-checked'), 'false')

  await scopeDialog
    .getByRole('button', { name: '收起收录资料', exact: true })
    .click()

  await folderOption.click()

  await notesOption.press('Space')

  await chatOption.click()

  await scopeDialog.getByText('保存范围', { exact: true }).click()

  await page.getByRole('button', { name: '会话知识库 · 已选 3 项' }).waitFor()

  await page.getByLabel('发送任务', { exact: true }).click()

  assert.deepEqual(knowledgeWrites.get('thread.start')?.knowledgeScope, [
    'folder:fixture-folder',
    'knowledge',
    'chatTurn',
  ])

  await scopeTrigger.click()

  assert.equal(await notesOption.getAttribute('aria-checked'), 'true')

  assert.equal(await chatOption.getAttribute('aria-checked'), 'true')

  const selectAll = scopeDialog.getByText('全选', { exact: true })

  await selectAll.hover()

  assert.equal(
    await selectAll.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    ),
    'rgba(0, 0, 0, 0)',
  )

  await selectAll.click()
  const tickColor = await notesOption
    .locator('.checkbox-tick')
    .evaluate((element) => getComputedStyle(element).borderRightColor)

  assert.equal(
    tickColor,
    await notesOption
      .locator('.checkbox-mark')
      .evaluate((element) => getComputedStyle(element).borderRightColor),
  )

  await scopeDialog.getByText('保存范围', { exact: true }).click()

  await page.getByRole('button', { name: '会话知识库 · 全部' }).waitFor()
  const activeScopeColor = await scopeTrigger.evaluate(
    (element) => getComputedStyle(element).color,
  )

  assert.equal(activeScopeColor, tickColor)

  assert.notEqual(activeScopeColor, inactiveScopeColor)

  assert.equal(knowledgeWrites.get('thread.knowledgeScope').scope, 'all')

  await t.test('生图命令在同一条助手回复中显示两张图片', async () => {
    await composerDraft.fill('/生图 2 山间日出')

    await page.getByLabel('发送任务', { exact: true }).click()

    const reply = page
      .locator('.agent-reply')
      .filter({ hasText: '已生成 2 张图片' })

    await reply.locator('.attachment-thumbnail').nth(1).waitFor()

    assert.equal(await reply.locator('.attachment-thumbnail').count(), 2)

    if (process.env.CODER_NOTE_INSPECT) {
      await reply.screenshot({
        path: join(tmpdir(), 'coder-chat-generated-pictures.png'),
      })
    }

    await reply.getByLabel('预览 生成图片 2.png').click()

    const preview = page
      .locator('.attachment-preview')
      .filter({ hasText: '生成图片 2.png' })

    await preview.getByLabel('关闭图片预览').waitFor()

    await preview.getByLabel('关闭图片预览').click()
  })

  await t.test('单屏顶部内存图标使用双层主题配色', async () => {
    responses['device.status'].capabilities.push('device.memory')

    responses['device.resourceMonitorStatus'] = {
      enabled: true,
      intervalSeconds: 30,
    }

    responses['device.memory'] = {
      totalBytes: 16 * 1024 ** 3,
      availableBytes: 8 * 1024 ** 3,
      bandwidth: null,
      network: null,
      updatedAt: Date.now(),
    }

    await visit('knowledge')
    const memory = page.getByLabel('查看电脑资源 · 内存 50%')

    await memory.waitFor()

    assert.equal(await memory.locator('.memory-usage').count(), 0)
    const icon = memory.locator('.memory-symbol')
    const readColors = (locator) =>
      locator.evaluate((element) => ({
        outline: getComputedStyle(element, '::before').backgroundColor,
        accent: getComputedStyle(element, '::after').backgroundColor,
        mask: getComputedStyle(element, '::before').maskImage,
      }))
    const colors = await readColors(icon)

    assert.match(colors.mask, new RegExp('memory-status\\.svg'))

    assert.equal(colors.outline, 'rgb(255, 255, 255)')

    assert.equal(colors.accent, 'rgb(175, 241, 198)')

    await memory.click()
    const resource = page.getByRole('dialog', { name: '电脑资源' })
    const summaryIcon = resource.locator('.resource-summary .memory-symbol')

    await summaryIcon.waitFor()

    assert.deepEqual(await readColors(summaryIcon), colors)

    await resource.getByLabel('关闭电脑资源').click()
  })

  const offline = await browser.newPage({
    viewport: { width: 960, height: 720 },
  })

  await offline.route('**/__coder/storage/status', (route) =>
    route.fulfill({
      json: {
        status: 'offline',
        path: 'C:\\Users\\fixture\\.coder',
        target: 'E:\\CodeR 数据\\.coder',
      },
    }),
  )
  const disconnected = new URL(origin)

  disconnected.hash =
    '/pages/workspace/index?localSetup=' +
    encodeURIComponent(
      JSON.stringify({ port: 65534, token: 'offline-fixture' }),
    )

  await offline.goto(disconnected.toString())

  await offline
    .getByRole('alert')
    .filter({ hasText: '找不到 CodeR 数据目录 .coder' })
    .getByText(new RegExp('E:\\\\CodeR 数据'))
    .waitFor()
})
