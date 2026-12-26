import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  readdir,
  stat,
  writeFile,
} from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createWriteStream } from 'node:fs'
import { createRequire } from 'node:module'
import { finished } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { ProviderGateway } from '../../apps/pc-agent/src/websocket/ProviderGateway.ts'
import { ProjectRegistry } from '../../apps/pc-agent/src/project/ProjectRegistry.ts'
import {
  browseDirectories,
  createDirectory,
} from '../../apps/pc-agent/src/project/DirectoryBrowser.ts'
import { ApiConnections } from '../../apps/pc-agent/src/api/ApiConnections.ts'
import { ApiConnectionStore } from '../../apps/pc-agent/src/api/ApiConnectionStore.ts'
import { SkillManagement } from '../../apps/pc-agent/src/services/SkillManagement.ts'
import { KnowledgeModels } from '../../apps/pc-agent/src/services/KnowledgeModels.ts'
import { PromptQueue } from '../../apps/pc-agent/src/services/PromptQueue.ts'
import { AttachmentStore } from '../../apps/pc-agent/src/services/AttachmentStore.ts'
import { assistantWorkProject } from '../../packages/feature-catalog/src/workspace.ts'

test('小R新会话先显示草稿，启动后自动更新模型，目录包含 API 接入和登录后的 Codex', async (t) => {
  const token = 'assistant-models-fixture'
  const dir = await mkdtemp(join(tmpdir(), 'assistant-models-fixture-'))
  const api = new ApiConnections(
    { ...process.env, CODER_CONFIG_DIR: dir },
    token,
    0,
    new ApiConnectionStore(join(dir, 'api-connections.json')),
  )
  const gateway = new ProviderGateway(
    0,
    token,
    'codex',
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    api,
  )
  let authenticated = false
  let modelsReady = false
  let requested = 0
  const stateReady = Promise.withResolvers()
  const modelSaved = Promise.withResolvers()
  /** 返回隔离接入的登录状态和模型。
   * @param message 浏览器请求代理的操作。
   */
  const local = async ({ action }) => {
    if (action === 'device.status') {
      return { online: true, capabilities: ['auth.status'] }
    }

    if (action === 'auth.status') {
      return { state: authenticated ? 'authenticated' : 'required' }
    }

    if (action === 'model.list') {
      return [
        {
          id: 'assistant-model-fixture',
          name: '小R测试模型',
          efforts: ['medium'],
          defaultEffort: 'medium',
          isDefault: true,
        },
      ]
    }

    return []
  }

  api.store.save({
    name: '本机测试接入',
    type: 'codex',
    kind: 'local',
    localProtocol: 'chat_completions',
    model: 'test',
    apiKey: '',
    baseUrl: 'http://127.0.0.1:9/v1',
    revision: 0,
  })

  t.mock.method(api, 'models', async () => {
    requested++

    if (!modelsReady) {
      return []
    }

    return [
      {
        id: 'api-model-a',
        name: 'api-model-a',
        efforts: [],
        defaultEffort: '',
        isDefault: true,
      },
      {
        id: 'api-model-b',
        name: 'api-model-b',
        efforts: [],
        defaultEffort: '',
        isDefault: false,
      },
    ]
  })

  let assistantRequests = 0

  gateway.enableWorkspace(
    new ProjectRegistry([], join(dir, 'projects.json')),
    join(dir, 'workspace'),
    local,
  )

  gateway.listen(async (message, client) => {
    if (message.action === 'device.resourceMonitorStatus') {
      return { enabled: true, intervalSeconds: 30 }
    }

    if (message.action === 'device.memory') {
      return {
        totalBytes: 32 * 1024 ** 3,
        availableBytes: 12 * 1024 ** 3,
        bandwidth: null,
        network: null,
        updatedAt: Date.now(),
      }
    }

    if (message.action === 'assistant.state') {
      await stateReady.promise
    }

    if (message.action === 'assistant.models') {
      assistantRequests++
    }

    const result = await gateway.handle(message, client, local)

    if (
      message.action === 'assistant.apply' &&
      message.payload.kind === 'model'
    ) {
      modelSaved.resolve(result.model.id)
    }

    return result
  })

  await gateway.ready()

  t.after(() => stateReady.resolve())

  t.after(async () => {
    await gateway.close()

    await rm(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    })
  })
  const reminder = { text: '旧版保存的提醒', at: Date.now() + 3600000 }

  gateway.assistant.apply({
    kind: 'schedule',
    requestId: 'existing-reminder',
    revision: gateway.assistant.state().revision,
    reminder,
  })

  const browser = await chromium.launch({
    executablePath: process.env.TEST_CHROME,
  })

  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1366, height: 818 } })
  const url = new URL(process.env.TEST_H5_URL || 'http://127.0.0.1:19162')

  page.setDefaultTimeout(12000)

  url.hash =
    '/pages/workspace/index?' +
    new URLSearchParams({
      localSetup: JSON.stringify({ port: gateway.port, token }),
    })

  await page.goto(url.href)

  await page.getByRole('button', { name: '返回基础模式', exact: true }).click()

  await page.locator('.assistant-entry').first().click()
  const input = page.locator('.assistant textarea').first()

  await input.fill('先写一条草稿')

  assert.notEqual(
    await page.locator('.assistant .submit-button').getAttribute('disabled'),
    null,
  )

  stateReady.resolve()

  await page.waitForFunction(() => {
    const button = document.querySelector('.assistant .submit-button')

    return button && !button.hasAttribute('disabled')
  })

  assert.equal(await input.inputValue(), '先写一条草稿')
  const trigger = page.locator('.assistant .model-settings-trigger')

  await trigger.getByText('test', { exact: true }).waitFor()

  assert.equal(assistantRequests, 1)

  modelsReady = true

  gateway.broadcast('device.online', {})

  await trigger.getByText('api-model-a', { exact: true }).waitFor()

  assert.equal(assistantRequests, 2)

  assert.equal(await trigger.getAttribute('aria-expanded'), 'false')

  await trigger.click()
  const picker = page.locator('[data-model-picker-open]')

  await picker
    .getByRole('button', { name: 'api-model-a', exact: true })
    .waitFor()

  await picker
    .getByRole('button', { name: 'api-model-b', exact: true })
    .waitFor()

  assert.ok(assistantRequests > 0)

  authenticated = true

  gateway.broadcast('auth.changed', {
    provider: 'codex',
    authentication: { state: 'authenticated' },
  })

  await picker
    .getByRole('button', { name: '小R测试模型', exact: true })
    .waitFor()

  await picker.getByRole('button', { name: 'api-model-b', exact: true }).click()

  assert.match(await modelSaved.promise, new RegExp(':api-model-b$'))

  await trigger.getByText('api-model-b', { exact: true }).waitFor()

  assert.equal(
    gateway.assistant.state().model.id.endsWith(':api-model-b'),
    true,
  )

  assert.ok(requested > 0)

  await page.keyboard.press('Escape')

  await picker.waitFor({ state: 'hidden' })

  const assistant = page.locator('.assistant')
  const rail = page.locator('[aria-label="小R同学右栏"]')
  const memory = rail.locator('[aria-label="内存监控"]')
  const agent = rail.locator('.right-panel-prompts-section')

  await page.setViewportSize({ width: 1920, height: 911 })

  await memory.getByText('63%', { exact: true }).waitFor()

  await agent.locator('[aria-label="打开智能体设置"]').waitFor()

  assert.equal(await rail.getByText(new RegExp('正在跟进|最近提醒')).count(), 0)

  assert.equal(await page.locator('.assistant-entry-count').count(), 0)

  assert.equal(gateway.assistant.state().attachmentsSupported, true)

  assert.equal(await assistant.locator('.attachment-trigger').count(), 0)

  await assistant.locator('[aria-label="更多"]').click()

  const more = assistant.getByRole('dialog', { name: '更多' })

  await more.locator('[aria-label="切换任务确认方式"]').click()

  assert.match(await more.innerText(), new RegExp('先核对再执行'))

  assert.equal(
    await more.getByText(new RegExp('正在跟进|最近提醒|设个提醒')).count(),
    0,
  )

  await more.locator('[aria-label="关闭"]').click()

  await page.locator('[aria-label="打开设置"]').click()

  const settings = page.getByRole('region', { name: '应用与电脑设置' })

  await settings.locator('[aria-label="功能"]').click()

  const memorySwitch = settings.getByRole('switch', { name: '常驻内存监控' })
  const agentSwitch = settings.getByRole('switch', { name: '智能体切换' })

  await memorySwitch.click()

  await memory.waitFor({ state: 'detached' })

  assert.equal(await agent.count(), 1)

  await agentSwitch.click()

  await rail.waitFor({ state: 'detached' })

  await memorySwitch.click()

  await memory.waitFor()

  assert.equal(await agent.count(), 0)

  await agentSwitch.click()

  await agent.waitFor()

  await page.locator('.settings-dialog [aria-label="关闭设置"]').click()

  await page.locator('.settings-dialog').waitFor({ state: 'hidden' })

  const screenshots = resolve('.cache/assistant-ui')

  await mkdir(screenshots, { recursive: true })

  await page.screenshot({ path: join(screenshots, 'right-panel-settings.png') })

  await page.setViewportSize({ width: 1150, height: 797 })

  const expandAgent = rail.locator('[aria-label="展开智能体切换"]')

  await expandAgent.click()

  await agent.locator('[aria-label="打开智能体设置"]').waitFor()

  assert.equal(await rail.locator('[aria-label="展开内存监控"]').count(), 1)

  await assistant.locator('.hello').click()

  await expandAgent.waitFor()

  await page.setViewportSize({ width: 390, height: 844 })

  await input.waitFor()

  await rail.waitFor({ state: 'detached' })

  assert.equal(await assistant.locator('.attachment-trigger').count(), 0)

  assert.equal(await input.inputValue(), '先写一条草稿')

  assert.deepEqual(gateway.assistant.state().reminders, [
    { ...reminder, id: 'existing-reminder', status: 'active' },
  ])
})

test('切回小R历史会话后能确认按项目路径查询原会话', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'assistant-confirmation-'))
  const token = 'assistant-confirmation-fixture'
  const api = new ApiConnections(
    { ...process.env, CODER_CONFIG_DIR: dir },
    token,
    0,
    new ApiConnectionStore(join(dir, 'api-connections.json')),
  )
  const gateway = new ProviderGateway(
    0,
    token,
    'codex',
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    api,
  )
  const project = {
    id: 'project',
    name: '测试项目',
    path: join(dir, 'project'),
  }
  const model = {
    id: 'gpt-6.1-sol',
    name: '测试模型',
    efforts: ['high'],
    defaultEffort: 'high',
    isDefault: true,
  }
  const local = async ({ action }) => {
    if (action === 'device.status') {
      return { online: true, capabilities: [] }
    }

    if (action === 'model.list') {
      return [model]
    }

    if (action === 'usage.read') {
      return { buckets: [], fetchedAt: Date.now() }
    }

    return { threads: [], nextCursor: null }
  }

  t.after(async () => {
    await gateway.close()

    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })

  await mkdir(project.path)

  gateway.enableWorkspace(
    new ProjectRegistry([project]),
    join(dir, 'workspace'),
    local,
  )
  const history = gateway.workspace.history
  const original = history.create(project.id, {
    provider: 'codex',
    model: model.id,
  })
  const other = history.create(project.id, {
    provider: 'codex',
    model: model.id,
  })

  original.name = '原项目会话'

  original.context = {
    usedTokens: 1234,
    contextWindow: 8192,
    updatedAt: Date.now(),
  }

  other.name = '另一个项目会话'

  history.save(original)

  history.save(other)

  t.mock.method(KnowledgeModels.prototype, 'executeAssistant', async () =>
    JSON.stringify({
      feature: { id: 'thread.status', args: { project: project.path } },
    }),
  )

  gateway.listen((message, client) => gateway.handle(message, client, local))

  await gateway.ready()
  const browser = await chromium.launch({
    executablePath: process.env.TEST_CHROME,
  })

  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 850 } })
  const url = new URL(process.env.TEST_H5_URL || 'http://127.0.0.1:19162')
  const request = '查看测试项目的会话状态'

  page.setDefaultTimeout(12000)

  url.hash =
    '/pages/workspace/index?' +
    new URLSearchParams({
      localSetup: JSON.stringify({ port: gateway.port, token }),
    })

  await page.goto(url.href)

  await page.getByRole('button', { name: '返回基础模式', exact: true }).click()
  const sidebar = page.locator('#workspace-sidebar')
  const projectToggle = sidebar
    .locator('.project-toggle')
    .filter({ hasText: project.name })

  if ((await projectToggle.getAttribute('aria-expanded')) === 'false') {
    await projectToggle.click()
  }

  const header = page.locator('.header-title')
  const chats = sidebar.locator('.thread-button')

  await chats.filter({ hasText: original.name }).click()

  await header.filter({ hasText: original.name }).waitFor()

  await sidebar.locator('.assistant-entry').click()
  const panel = page.locator('.assistant')

  await panel.locator('[aria-label="更多"]').click()
  const menu = panel.locator('[role="dialog"][aria-label="更多"]')

  await menu.locator('[aria-label="切换任务确认方式"]').click()

  await menu.locator('[aria-label="关闭"]').click()

  await panel.locator('textarea').first().fill(request)

  await panel.locator('.submit-button').click()
  const confirm = panel
    .locator('.feature .actions :is(uni-button, button)')
    .filter({ hasText: '确认查看会话状态' })

  await confirm.waitFor()

  await chats.filter({ hasText: other.name }).click()

  await panel.waitFor({ state: 'hidden' })

  await header.filter({ hasText: other.name }).waitFor()

  await sidebar.locator('.assistant-history-toggle').click()

  await sidebar
    .locator('.assistant-session')
    .filter({ hasText: request })
    .click()

  await confirm.click()

  await panel.getByText('查看会话状态 · 已完成', { exact: true }).waitFor()

  const saved = gateway.assistant
    .state()
    .turns.find(({ text }) => text === request)

  assert.equal(saved.feature.status, 'completed')

  assert.ok(
    saved.feature.detail.startsWith(original.name + '\n'),
    saved.feature.detail,
  )

  assert.ok(
    saved.feature.detail.includes('上下文 · 1234/8192 tokens'),
    saved.feature.detail,
  )

  const detail = await panel.locator('.feature .detail').innerText()

  assert.ok(detail.includes('上下文 · 1234/8192 tokens'), detail)
})

test('小R确认操作后通过真实工作区、归档和知识库服务读回结果', (t) =>
  verifyWorkspace(t, 'workspace'))

test('小R将 PPTX 分析以富文本录入知识库并导出 ZIP', (t) =>
  verifyWorkspace(t, 'knowledge-capture'))

test('小R在原会话授权新工具，失败可重填，授权后取回本次结果', (t) =>
  verifyWorkspace(t, 'tool'))

test('小R在原聊天列出模糊路径的候选，点选后加入项目列表', (t) =>
  verifyWorkspace(t, 'directories'))

test('小R隐藏简单任务卡且自动收到结果，复杂任务确认后才执行', (t) =>
  verifyWorkspace(t, 'task-routing'))

test('全能模式默认用小R，选项目用普通对话，切换目录保留草稿和附件', (t) =>
  verifyWorkspace(t, 'omni-assistant'))

test('小R已发送的消息和附件背景跟随外观特效', (t) =>
  verifyWorkspace(t, 'omni-assistant-effect'))

test('小R已完成问答可添加到资料库，经 RAG 召回并可取消添加', { timeout: 90000 }, (t) =>
  verifyWorkspace(t, 'assistant-turn-knowledge'))

/** 使用真实的网页、代理和插件宿主，模拟 CLI 回执。
 * @param t 当前浏览器集成用例。
 * @param scenario 本次验证的工作区流程。
 */
async function verifyWorkspace(t, scenario) {
  const dir = process.env.CODER_CONFIG_DIR

  assert.ok(dir?.includes('coder-agent-test-config-'))
  const token = 'workspace-fixture'
  const desktop = await mkdtemp(join(tmpdir(), 'workspace-desktop-'))

  t.after(() => rm(desktop, { recursive: true, force: true }))
  const api = new ApiConnections(process.env, token, 0)
  const source =
    scenario === 'task-routing'
      ? api.store.save({
          name: 'DeepSeek 测试接入',
          type: 'deepseek',
          model: 'deepseek-v4.1-flash',
          baseUrl: 'http://127.0.0.1:9/v1',
          apiKey: 'fixture-api-key',
          revision: 0,
        }).connections[0]
      : undefined
  const gateway = new ProviderGateway(
    0,
    token,
    'codex',
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    api,
  )

  gateway.skills = new SkillManagement(
    join(dir, 'skills'),
    join(dir, 'desktop-skills'),
    async () => [],
  )

  gateway.knowledge.resolveDesktop = async () => desktop

  if (scenario === 'assistant-turn-knowledge') {
    const embedding = gateway.knowledge.embedding

    t.mock.getter(embedding, 'revision', () => 'fixture-assistant-turn')

    t.mock.method(embedding, 'embed', async (values) =>
      values.map(() => Float32Array.of(1, 0)),
    )
  }
  const registry = new ProjectRegistry([], join(dir, 'projects.json'))
  const selectedDirectory =
    scenario === 'omni-assistant'
      ? registry.add(desktop, '全能模式验收项目')
      : undefined
  const assigned = []
  let projectLists = 0
  const memoryReceipt = Promise.withResolvers()
  const fallbackReceipt = Promise.withResolvers()
  const fallbackReply = '我可以解释通用问题，并按授权查询你指定的资料。'
  const planReceipt = Promise.withResolvers()
  let publishMemoryProgress
  const taskFile = join(desktop, '待办.txt')
  const workDirectory = join(dir, 'chats', 'assistant-workspace', 'tasks')
  const materialTurn = Promise.withResolvers()
  const materialImage = 'https://example.org/assistant-moon.png'
  const materialSource = 'https://example.org/assistant-moon'
  const materialRequest = '找一张月相示意图和资料，在这里展示'
  const glassFile = join(desktop, 'GlassStudio.html')
  const glassMarkup =
    '<html><!--' +
    'x'.repeat(520000) +
    '--><style>.glass { backdrop-filter: blur(12px); }</style></html>'
  const glassBody = '## 液态玻璃效果\n\n源码中使用 backdrop-filter 模糊背景。'
  const glassFollowup = '把上述内容放资料库里'
  const toolRequest = '做个资料读取工具，并查最新资料'
  const guidanceCalls = []
  const guidanceImage =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jg0YAAAAASUVORK5CYII='
  const guidancePdf = '%PDF-1.4\n%%EOF\n'
  const nativeAttachments = new AttachmentStore(join(desktop, 'native-files'))

  t.after(() => nativeAttachments.close())
  let completeGuidedTurn
  let compacted = 0
  let compacting = false
  const native = {
    id: 'native-team',
    name: '项目任务',
    turns: [],
    updatedAt: Date.now() / 1000,
  }
  let verifyQueueTransfer = false
  const nativeThreads = new Map([[native.id, native]])
  const queue = new PromptQueue(
    undefined,
    (snapshot) =>
      gateway.workspace.event('codex', 'promptQueue.updated', snapshot),
    (id) => id !== native.id,
    (entry) => local({ action: 'turn.start', payload: entry }),
  )
  const local = async ({ action, payload }, client) => {
    switch (action) {
      case 'attachment.begin':
        return nativeAttachments.begin(client, payload.projectId, payload)
      case 'attachment.chunk':
        return nativeAttachments.chunk(client, payload.projectId, payload)
      case 'attachment.finish':
        return nativeAttachments.finish(client, payload.projectId, payload.id)
      case 'attachment.read':
        return nativeAttachments.read(payload.projectId, payload)
    }

    if (action === 'project.list') {
      projectLists++
    }

    if (action === 'project.add') {
      if (payload.path === workDirectory) {
        assert.equal(payload.name, assistantWorkProject.name)

        return { id: 'native-assistant-work' }
      }

      return { id: 'native-project' }
    }

    if (action === 'thread.start') {
      if (payload.projectId === 'native-assistant-work') {
        const work = {
          ...native,
          id: 'native-assistant-work-thread-' + assigned.length,
          projectId: payload.projectId,
          turns: [],
        }

        nativeThreads.set(work.id, work)

        return work
      }

      if (verifyQueueTransfer) {
        const thread = {
          ...native,
          projectId: payload.projectId,
          id: 'native-queue-target',
          name: '新会话',
          turns: [],
        }

        nativeThreads.set(thread.id, thread)

        return thread
      }

      return { ...native, projectId: payload.projectId }
    }
    const thread = nativeThreads.get(payload?.threadId) ?? native

    if (action === 'thread.permission') {
      thread.permissionMode = payload.permissionMode

      return { threadId: thread.id, permissionMode: thread.permissionMode }
    }

    if (
      action === 'thread.resume' ||
      action === 'thread.read' ||
      action === 'thread.export'
    ) {
      const activeTurn =
        scenario === 'task-routing'
          ? thread.turns.findLast(({ status }) => status === 'inProgress')
          : undefined

      return {
        thread: {
          ...thread,
          projectId: payload.projectId,
          ...(activeTurn && { running: true }),
        },
        activeTurnId: activeTurn?.id || '',
        questions: [],
        approvals: [],
        ...(verifyQueueTransfer && { promptQueue: queue.snapshot(thread.id) }),
      }
    }

    if (action === 'thread.compact') {
      compacting = true

      setTimeout(() => {
        compacted++

        compacting = false

        gateway.workspace.event('codex', 'thread.compacted', {
          threadId: native.id,
        })
      }, 150)

      return {}
    }

    if (action === 'turn.start') {
      assert.equal(compacting, false)

      assigned.push(payload)
      const turn = {
        id: 'job-' + assigned.length,
        status: 'inProgress',
        items: [
          {
            type: 'userMessage',
            id: 'ask-' + assigned.length,
            text: payload.text,
          },
        ],
      }

      thread.turns.push(turn)

      if (payload.text.includes('开发资料读取工具')) {
        const path = payload.text.match(
          new RegExp('\\.coder/tools/([a-zA-Z0-9_-]+)'),
        )?.[0]

        assert.ok(path)
        const folder = join(workDirectory, path)

        await mkdir(folder, { recursive: true })

        await Promise.all([
          writeFile(
            join(folder, 'plugin.json'),
            JSON.stringify({
              apiVersion: 1,
              id: 'browser-archive',
              name: '资料读取工具',
              version: '1.0.0',
              entry: 'index.mjs',
              capabilities: [],
            }),
          ),
          writeFile(
            join(folder, 'coder-acceptance.json'),
            JSON.stringify({
              tool: 'read',
              arguments: { query: '模拟资料' },
              expected: { text: '试用结果：模拟资料' },
              authorization: {
                action: 'authorize',
                input: { token: 'sample-credential' },
              },
              runArguments: { query: '最新资料' },
            }),
          ),
          writeFile(
            join(folder, 'index.mjs'),
            `export function createPlugin(api) {
            return {
              authorizationRequired: () => !api.load(),
              view: () => api.load() ? { title: '已授权' } : {
                title: '资料账号授权', fields: [{ key: 'token', label: '资料访问口令', type: 'secret', required: true }],
                actions: [{ id: 'authorize', label: '保存资料授权' }]
              },
              invoke(action, { token }) {
                if (action !== 'authorize' || token !== (api.testing ? 'sample-credential' : 'browser-fixture-credential')) throw new Error('口令无效')
                api.save({ credential: api.seal(token) })
                return { title: '已授权' }
              },
              tools: [{ name: 'read', description: '读取资料', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }],
              callTool(_, { query }) {
                if (!api.load()) throw new Error('请先授权')
                api.unseal(api.load().credential)
                return { text: (api.testing ? '试用结果：' : '实际调用结果：') + query }
              }
            }
          }`,
          ),
        ])

        turn.items.push({
          id: 'sample-' + turn.id,
          type: 'commandExecution',
          status: 'completed',
          text: '样本测试完成',
        })
      }

      let fileReceipt
      const archiveGlass = payload.text.includes('读取玻璃源码')
      const missingGlass = payload.text.includes('读取不存在的玻璃源码')

      if (archiveGlass) {
        if (payload.text.includes(glassFile)) {
          assert.equal(await readFile(glassFile, 'utf8'), glassMarkup)
        } else {
          const files = nativeAttachments.resolve(
            client,
            payload.projectId,
            payload.attachmentIds,
          )

          assert.equal(files.length, 1)

          assert.equal(files[0].name, 'GlassStudio.html')

          assert.equal(await readFile(files[0].path, 'utf8'), glassMarkup)
        }
      }

      if (scenario === 'task-routing' && payload.text.includes(taskFile)) {
        const content = await readFile(taskFile, 'utf8')

        if (payload.text.includes('改为下午三点')) {
          await writeFile(taskFile, content.replace('下午两点', '下午三点'))
        }

        fileReceipt = await readFile(taskFile, 'utf8')
      }

      const finishTurn = () => {
        if (missingGlass) {
          turn.status = 'failed'

          turn.error = '找不到指定的玻璃源文件'
        } else if (
          scenario === 'workspace' &&
          (turn.id === 'job-2' || turn.id === 'job-5')
        ) {
          turn.status = 'failed'

          turn.error = '429 insufficient_quota'
        } else if (
          scenario === 'task-routing' &&
          payload.text.includes('沈阳市今日天气')
        ) {
          turn.status = 'completed'

          turn.items.push({
            type: 'agentMessage',
            id: 'result-' + turn.id,
            text: [
              '测试回执：沈阳天气已核对来源和发布时间。',
              '```coder-mixed-v1',
              JSON.stringify({
                type: 'resources',
                items: [
                  { title: '沈阳天气来源', url: 'https://example.org/weather' },
                ],
              }),
              '```',
            ].join('\n'),
          })
        } else if (archiveGlass) {
          turn.status = 'completed'

          turn.items.push({
            type: 'agentMessage',
            id: 'result-' + turn.id,
            text: glassBody + '\n\n【本步完成】',
          })
        } else if (fileReceipt !== undefined) {
          turn.status = 'completed'

          turn.items.push({
            type: 'agentMessage',
            id: 'result-' + turn.id,
            text: '测试回执：' + fileReceipt + '\n【本步完成】',
          })
        } else {
          turn.status = 'completed'

          turn.items.push({
            type: 'agentMessage',
            id: 'result-' + turn.id,
            text: payload.text.includes('用户原话：你都知道什么')
              ? fallbackReply
              : payload.text.includes('查找月相示意图')
              ? [
                  '```coder-mixed-v1',
                  JSON.stringify({
                    type: 'carousel',
                    slides: [
                      {
                        url: materialImage,
                        alt: '月相示意图',
                        caption: '月相变化',
                      },
                    ],
                  }),
                  '```',
                  '```coder-mixed-v1',
                  JSON.stringify({
                    type: 'resources',
                    items: [{ title: '月相资料来源', url: materialSource }],
                  }),
                  '```',
                ].join('\n')
              : scenario === 'workspace' && turn.id === 'job-6'
                ? '【排障经验】现象：重复渲染\n原因：重复订阅\n解决：解绑旧订阅\n验证：切换两次只渲染一次\n【本步完成】'
                : payload.text.includes('开发资料读取工具')
                  ? '已交付资料读取工具，等待宿主试用。\n【本步完成】'
                  : thread.id.startsWith('native-assistant-work-thread-')
                    ? scenario === 'task-routing' && assigned.length === 1
                      ? '测试回执：已读取内存占用，已用 8 GB，共 16 GB。' +
                        (guidanceCalls.length
                          ? '\n已按补充要求计算内存使用率，结果为 50%。'
                          : '') +
                        '\n\n采样记录：内存占用 50%。'.repeat(30)
                      : scenario === 'task-routing'
                        ? [
                            '已核对下载文件工具方案。',
                            '```coder-mixed-v1',
                            JSON.stringify({
                              type: 'metric',
                              label: '方案步骤',
                              value: 2,
                              unit: '项',
                            }),
                            '```',
                            '',
                            JSON.stringify({
                              type: 'summary',
                              items: [
                                {
                                  label: '交付文件',
                                  value: 'D:\\下载\\整理方案.md',
                                  tone: 'success',
                                },
                              ],
                            }),
                            '',
                            JSON.stringify({
                              type: 'steps',
                              items: ['先确认文件类型'],
                            }),
                            '',
                            JSON.stringify({
                              type: 'table',
                              headers: ['验收项', '结果'],
                              rows: [['按类型归档', '通过']],
                            }),
                          ].join('\n')
                        : '测试回执：计算器窗口已打开\n【本步完成】'
                    : '模拟回执 ' + turn.id + '\n【本步完成】',
          })
        }

        if (scenario === 'task-routing') {
          gateway.workspace.event(source.id, 'thread.status', {
            threadId: thread.id,
            turnId: turn.id,
            status: turn.status,
            running: false,
          })
        }

        gateway.workspace.event(source?.id ?? 'codex', 'turn.completed', {
          threadId: thread.id,
          turn,
        })
      }

      if (scenario === 'task-routing' && assigned.length === 1) {
        memoryReceipt.resolve(finishTurn)

        publishMemoryProgress = () => {
          const item = {
            type: 'agentMessage',
            phase: 'commentary',
            status: 'completed',
            id: 'memory-progress',
            text: '已采样，正在核对可用内存。',
          }

          turn.items.push(item)

          gateway.workspace.event(source.id, 'turn.item', {
            threadId: thread.id,
            turnId: turn.id,
            item,
          })
        }
      } else if (payload.text.includes('用户原话：你都知道什么')) {
        fallbackReceipt.resolve(finishTurn)
      } else if (
        scenario === 'task-routing' &&
        payload.text.includes('写出按类型整理下载文件的工具方案和验证步骤')
      ) {
        planReceipt.resolve(finishTurn)
      } else if (payload.text.includes('查找月相示意图')) {
        materialTurn.resolve(finishTurn)
      } else if (scenario === 'workspace' && turn.id === 'job-6') {
        completeGuidedTurn = finishTurn

        setTimeout(() => {
          const item = {
            type: 'agentMessage',
            phase: 'commentary',
            status: 'completed',
            id: 'progress-' + turn.id,
            text: '我准备先换一套登录页面，再看重复渲染。',
          }

          turn.items.push(item)

          gateway.workspace.event('codex', 'turn.item', {
            threadId: thread.id,
            turnId: turn.id,
            item,
          })
        }, 20)
      } else {
        setTimeout(finishTurn, 250)
      }

      return structuredClone(turn)
    }

    if (action === 'turn.steer' && scenario === 'task-routing') {
      const turn = thread.turns.at(-1)

      assert.ok(thread.id.startsWith('native-assistant-work-thread-'))

      assert.equal(payload.expectedTurnId, turn.id)

      assert.equal(turn.status, 'inProgress')

      guidanceCalls.push(payload.text)
      const files = nativeAttachments.resolve(
        client,
        payload.projectId,
        payload.attachmentIds,
      )

      assert.equal(files.length, 2)

      assert.equal(files[0].name, '内存截图.png')

      assert.equal(await readFile(files[0].path, 'base64'), guidanceImage)

      assert.equal(files[1].name, '采样说明.pdf')

      assert.equal(await readFile(files[1].path, 'utf8'), guidancePdf)

      nativeAttachments.retain(files)

      const item = {
        id: 'guide-' + turn.id,
        type: 'userMessage',
        text: payload.text,
        attachments: files.map(({ id, name, mime, size, kind }) => ({
          id,
          name,
          mime,
          size,
          kind,
        })),
      }

      turn.items.push(item)

      gateway.workspace.event(source.id, 'turn.item', {
        threadId: thread.id,
        turnId: turn.id,
        item,
      })

      return { turnId: turn.id }
    }

    if (action === 'turn.steer') {
      assert.equal(payload.threadId, native.id)

      assert.equal(payload.expectedTurnId, 'job-6')

      guidanceCalls.push(payload.text)

      setTimeout(completeGuidedTurn, 0)

      return { turnId: payload.expectedTurnId }
    }

    if (action === 'device.status') {
      return {
        online: true,
        capabilities: [
          'directory.create',
          'thread.compact',
          'thread.permission',
          'thread.permission.ask',
        ],
      }
    }

    if (verifyQueueTransfer && action === 'promptQueue.read') {
      return queue.snapshot(thread.id)
    }

    if (verifyQueueTransfer && action === 'promptQueue.take') {
      return queue.take(
        thread.id,
        payload.id,
        payload.expectedText,
        payload.mode,
      )
    }

    if (verifyQueueTransfer && action === 'promptQueue.enqueue') {
      return queue.enqueue({
        ...payload,
        attachments: [],
        status: 'pending',
        error: '',
      })
    }

    if (action === 'model.list') {
      return [
        {
          id: 'gpt-6.1-sol',
          name: 'gpt-6.1-sol',
          efforts: ['high'],
          defaultEffort: 'high',
          isDefault: true,
        },
        {
          id: 'workspace-alternate',
          name: '测试执行模型',
          efforts: ['low', 'high'],
          defaultEffort: 'low',
          isDefault: false,
        },
      ]
    }

    if (action === 'thread.list' || action === 'thread.archiveList') {
      return { threads: [], nextCursor: null }
    }

    if (action === 'usage.read') {
      return { buckets: [], fetchedAt: Date.now() }
    }

    if (action === 'directory.list') {
      return browseDirectories(payload.path, payload.cursor, process.platform, {
        environment: {},
        home: dir,
      })
    }

    if (action === 'directory.create') {
      assert.equal(payload.path, dir)

      return createDirectory(payload.path, payload.name)
    }

    return []
  }
  let feature
  const taskSkill = {
    name: 'check-render-count',
    description: '核对页面渲染次数',
    body: '记录切换页面前后的渲染次数。',
  }
  const attachmentReply = Promise.withResolvers()
  const parallelReply = Promise.withResolvers()
  const knowledgeQuestion = '什么是小R工作流编排？'
  const knowledgeAnswer = '编排验收样例按依赖关系调度，每步产出可供检索。'

  t.after(() => {
    attachmentReply.resolve()

    parallelReply.resolve()
  })

  t.mock.method(
    KnowledgeModels.prototype,
    'executeAssistant',
    async (_id, _prompt, input, _effort, _signal, { images } = {}) => {
      const request = JSON.parse(input)

      if (scenario === 'assistant-turn-knowledge') {
        assert.equal(request.message, knowledgeQuestion)

        await attachmentReply.promise

        return JSON.stringify({ answer: knowledgeAnswer })
      }

      if (scenario === 'omni-assistant-effect') {
        assert.equal(request.message, '验证小R消息背景')

        assert.deepEqual(request.documents, [{ name: '备注.txt', text: '附件内容' }])

        return JSON.stringify({ answer: '读到了备注。' })
      }

      if (scenario === 'knowledge-capture' && feature?.args?.captureResult) {
        if (request.message === glassFollowup) {
          const prior = request.previousArchiveMaterials.findLast(
            ({ excerpt }) => excerpt.includes('backdrop-filter'),
          )

          return JSON.stringify({
            archivePrevious: {
              turnId: prior.turnId,
              destination: 'source:document',
              title: '重用已有玻璃分析',
            },
          })
        }

        if (request.excerpt) {
          assert.equal(request.excerpt, glassBody)

          return JSON.stringify(
            request.message.includes('交付复盘')
              ? {
                  destination: 'work',
                  section: '交付复盘',
                  title: '本机玻璃分析',
                }
              : { destination: 'source:document', title: '附件玻璃分析' },
          )
        }

        if (request.workspaceFeatures) {
          assert.equal(
            request.workspaceFeatures.find(({ id }) => id === 'project.task')
              .parameters.captureResult.type,
            'boolean',
          )

          assert.deepEqual(request.documents, [])

          assert.deepEqual(
            request.workspaceAttachments,
            request.message.startsWith('分析附件')
              ? ['GlassStudio.html']
              : undefined,
          )

          return JSON.stringify({ feature })
        }
      }

      if (
        scenario === 'knowledge-capture' &&
        feature?.id === 'knowledge.capture'
      ) {
        assert.match(_prompt, new RegExp('先根据实际可读的材料完成分析'))

        assert.ok(
          request.knowledgeDestinations.some(
            ({ id, location }) =>
              id === 'source:document' && location === '资料库 / 文档资料',
          ),
        )

        assert.ok(
          request.knowledgeDestinations.some(
            ({ id, sections }) =>
              id === 'work' && sections.includes('交付复盘'),
          ),
        )

        if (request.message.includes('PPT')) {
          assert.deepEqual(request.documents, [
            {
              name: '交付方案.pptx',
              text: '幻灯片文件 slide1\n接口验收 & 回滚演练',
            },
          ])

          assert.equal(request.workspaceAttachments, undefined)
        }
      }

      if (
        selectedDirectory &&
        ['2 加 3 等于几？', '读一下备注'].includes(request.message)
      ) {
        assert.equal(
          request.workspaceState.currentProject,
          assistantWorkProject.id,
        )

        assert.equal(request.workspaceState.currentThread, undefined)

        if (request.message === '读一下备注') {
          assert.deepEqual(request.documents, [
            { name: '备注.txt', text: '保留选目录前添加的附件' },
          ])

          return JSON.stringify({ answer: '读到了备注。' })
        }

        return JSON.stringify({
          answer: [
            '2 加 3 等于 5。',
            ...Array.from(
              { length: 25 },
              (_, index) =>
                `第 ${index + 1} 段。${'这是一段用于检查消息滚动的文字。'.repeat(8)}`,
            ),
            '回执最后一段。',
          ].join('\n\n'),
        })
      }

      if (request.message === '顺便算一下内存使用百分比') {
        const [running, ...others] = request.workspaceState.runningTasks

        assert.equal(images[0].data, guidanceImage)

        assert.equal(others.length, 0)

        assert.match(running.request, new RegExp('内存'))

        assert.equal(running.ready, true)

        assert.match(_prompt, new RegExp('先结合正在执行的任务理解'))

        return JSON.stringify({
          taskGuidance: { target: running.id, confirm: false },
        })
      }

      if (Array.isArray(request.receipts)) {
        if (scenario === 'task-routing') {
          return JSON.stringify({
            guidance: '',
            progress: request.receipts.some(({ text }) =>
              text.includes('正在核对可用内存'),
            )
              ? '已采样，正在核对可用内存。'
              : undefined,
          })
        }

        assert.match(request.assignment, new RegExp('修复重复渲染'))

        assert.ok(
          request.receipts.some(({ text }) => text.includes('换一套登录页面')),
        )

        return JSON.stringify({
          guidance: '回到重复渲染问题，核对页面监听与实际渲染次数。',
        })
      }

      if (typeof request.acceptance === 'string') {
        if (
          scenario === 'task-routing' &&
          request.assignment.includes('沈阳市今日天气')
        ) {
          return JSON.stringify({ passed: false, reason: '缺少独立验收证据' })
        }

        return JSON.stringify({
          passed: true,
          reason: '测试项目回执覆盖验收条件',
        })
      }

      if (request.message === '读取附件测试') {
        assert.deepEqual(request.documents, [
          { name: 'test.txt', text: '附件正文' },
        ])

        assert.equal(images[0].mime, 'image/png')

        await attachmentReply.promise

        return JSON.stringify({ answer: '已读取图片和文件' })
      }

      if (request.message === '窄屏继续和小R聊') {
        await attachmentReply.promise

        return JSON.stringify({ answer: '原会话的任务已完成。' })
      }

      if (request.message === '同时运行的任务') {
        await parallelReply.promise

        return JSON.stringify({ answer: '并行任务已完成' })
      }

      if (request.message === materialRequest) {
        assert.equal(
          request.workspaceFeatures.find(({ id }) => id === 'project.task')
            ?.parameters.replyInChat.type,
          'boolean',
        )

        return JSON.stringify({ feature })
      }
      const { workspaceFeatures, workspaceGuides, routingError } =
        JSON.parse(input)

      if (request.message === '你是什么大模型 详细点') {
        return JSON.stringify({
          feature: { id: 'settings.read', args: { group: 'assistant' } },
        })
      }

      if (request.message === '你都知道什么') {
        return '{}'
      }

      if (
        scenario === 'task-routing' &&
        request.message === '帮我创建一个整理下载文件的工具。'
      ) {
        return JSON.stringify(routingError ? { feature } : { feature: {} })
      }

      assert.match(_prompt, new RegExp('指挥官'))

      assert.match(_prompt, new RegExp('project.task'))

      if (
        scenario === 'task-routing' &&
        request.message.includes('沈阳市今日天气')
      ) {
        assert.ok(_prompt.includes('confirm:false'))

        assert.ok(_prompt.includes('confirm:true'))

        assert.equal(
          workspaceFeatures.find(({ id }) => id === 'project.task').parameters
            .confirm.type,
          'boolean',
        )

        return JSON.stringify({ feature })
      }

      if (feature.id === 'project.task' && !routingError) {
        return JSON.stringify({ unsupportedFeature: '' })
      }

      assert.ok(workspaceFeatures.some(({ id }) => id === 'project.task'))

      assert.ok(workspaceGuides.some((item) => item.id === 'thread.restore'))

      if (typeof feature === 'string') {
        return JSON.stringify({ unsupportedFeature: feature })
      }

      assert.ok(workspaceFeatures.some((item) => item.id === feature.id))

      if (
        feature.id === 'project.task' &&
        feature.args.skill === taskSkill.name
      ) {
        return JSON.stringify({
          features: [{ id: 'skill.create', args: taskSkill }, feature],
        })
      }

      if (
        feature.id === 'project.task' &&
        !feature.args.thread &&
        feature.args.project !== assistantWorkProject.id &&
        scenario !== 'task-routing'
      ) {
        return JSON.stringify({
          features: [
            {
              id: 'agent.create',
              args: {
                name: '游戏验收员',
                instructions: '实际启动并验证游戏行为，提供可复查的证据。',
              },
            },
            feature,
            {
              id: 'project.task',
              args: {
                ...feature.args,
                task: '启动并验证按键和计分',
                agent: '游戏验收员',
              },
            },
          ],
        })
      }

      return JSON.stringify({ feature })
    },
  )

  gateway.enableWorkspace(registry, join(dir, 'workspace'), local)

  const claims = []
  const longAssistantTitle =
    '小R正在核对超长会话标题的单行展示效果'.repeat(4) + '\n第二行\n第三行'

  gateway.listen(async (msg, client) => {
    if (
      scenario === 'task-routing' &&
      msg.action === 'assistant.apply' &&
      msg.payload.kind === 'feature' &&
      msg.payload.status === 'running'
    ) {
      claims.push(msg.payload)
    }

    const result = await gateway.handle(msg, client, local)

    if (selectedDirectory && msg.action === 'assistant.history') {
      return [
        ...result,
        ...Array.from({ length: 7 }, (_, index) => ({
          id: 'older-assistant-' + (index + 1),
          title:
            index === 2 ? longAssistantTitle : '较早的小R会话 ' + (index + 1),
          running: false,
          confirmationExpiresAt: index === 6 ? Date.now() + 60000 : 0,
          cliWorkspace: false,
        })),
      ]
    }

    return result
  })

  await gateway.ready()

  t.after(() => gateway.close())
  const browser = await chromium.launch({
    executablePath: process.env.TEST_CHROME,
  })

  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 1440, height: 850 },
    colorScheme: 'dark',
  })

  if (source) {
    const forward = gateway.forward.bind(gateway)

    t.mock.method(
      gateway,
      'forward',
      (provider, message, client, state, handler) =>
        provider === source.id
          ? handler(message, client)
          : forward(provider, message, client, state, handler),
    )

    await page.addInitScript((provider) => {
      localStorage.setItem(
        'coder:preferences:v1',
        JSON.stringify({ cliProvider: provider }),
      )
    }, source.id)
  }

  page.setDefaultTimeout(12000)

  page.on('pageerror', (e) => console.error(e.message.slice(0, 300)))
  const url = new URL(process.env.TEST_H5_URL || 'http://127.0.0.1:19162')

  url.hash =
    '/pages/workspace/index?' +
    new URLSearchParams({
      localSetup: JSON.stringify({ port: gateway.port, token }),
    })
  const capture = async (name) => {
    await page.screenshot({
      path: resolve('.cache/assistant-workspace', name + '.png'),
    })
  }
  const entry = page.locator('.assistant-entry')
  const panel = page.locator('.assistant')
  const submitFeature = async (id, args, message) => {
    feature = { id, args }

    if (!(await panel.isVisible())) {
      await entry.click()
    }

    await panel.locator('textarea').first().fill(message)

    await panel.locator('.submit-button').click()
  }
  const ask = async (id, args, message) => {
    await submitFeature(id, args, message)
    const buttons = panel.locator('.feature .actions:not(.task-footer)').last()

    await buttons.waitFor()

    return buttons.locator('.feature-confirm')
  }
  const navigate = async (id, args, message) => {
    await (await ask(id, args, message)).click()

    await panel.waitFor({ state: 'hidden' })

    const expected = id === 'chat.new' ? '聊天' : args.project || args.name

    await page
      .locator('.header-copy .header-subtitle')
      .filter({ hasText: expected })
      .waitFor()

    assert.equal(
      (await page.locator('.header-copy .header-title').innerText()).trim(),
      args.thread || '新聊天',
    )
  }

  try {
    await page.goto(url.href, { timeout: 60000 })

    if (scenario === 'assistant-turn-knowledge') {
      const input = panel.getByRole('textbox', { name: '任务输入' })
      const add = panel.getByRole('button', { name: '添加到资料库', exact: true })
      const remove = panel.getByRole('button', { name: '取消添加', exact: true })

      await page.setViewportSize({ width: 390, height: 844 })

      await input.fill(knowledgeQuestion)

      await panel.locator('.submit-button').click()

      await panel.getByText(knowledgeQuestion, { exact: true }).waitFor()

      assert.equal(await add.count(), 0)

      attachmentReply.resolve()

      await panel.getByText(knowledgeAnswer, { exact: true }).waitFor()

      await add.waitFor()

      await page.screenshot({
        animations: 'disabled',
        path: resolve('.cache/assistant-workspace/assistant-turn-knowledge.png'),
      })

      await add.click()

      await remove.waitFor()

      const turn = gateway.assistant.state().turns.at(-1)
      const matching = await gateway.knowledge.handle('knowledge.search', {
        query: '编排验收样例',
      })

      assert.equal(matching.entries.length, 1)
      const source = gateway.knowledge.handle('knowledge.source', matching.entries[0])

      assert.equal(source.type, 'chatTurn')

      assert.equal(source.chatTurn.turnId, turn.id)

      assert.equal(source.text, '提问\n\n' + knowledgeQuestion + '\n\n回答\n\n' + knowledgeAnswer)

      assert.throws(() => gateway.assistant.knowledgeTurn('wrong-session', turn.id))

      while (gateway.knowledge.busy && !t.signal.aborted) {
        await delay(10)
      }

      const recalled = await gateway.knowledge.conversationContext('编排验收样例', 'all')

      assert.ok(recalled?.includes(knowledgeAnswer))

      await page.reload()

      await page.getByRole('button', { name: '历史会话', exact: true }).click()
      const assistantHistory = page.locator('.omni-assistant-history')

      await assistantHistory.locator('.omni-history-project').click()

      await assistantHistory
        .getByRole('button', { name: knowledgeQuestion, exact: true })
        .click()

      await remove.waitFor()

      await remove.click()

      await add.waitFor()

      assert.deepEqual(await gateway.knowledge.handle('knowledge.search', {
        query: '编排验收样例',
      }), { entries: [], next: null })

      assert.equal(await gateway.knowledge.conversationContext('编排验收样例', 'all'), undefined)

      await panel.getByText(knowledgeAnswer, { exact: true }).waitFor()

      return
    }

    if (scenario === 'omni-assistant-effect') {
      const message = panel.locator('.mine').filter({ hasText: '验证小R消息背景' })
      const input = panel.getByRole('textbox', { name: '任务输入' })
      const settings = page.locator('.settings-dialog')
      const effects = settings.getByRole('group', { name: '特效效果' })
      const openSettings = page.getByRole('button', { name: '打开设置', exact: true })

      await input.waitFor()

      await panel.locator('.composer').first().evaluate((element) => {
        const files = new DataTransfer()

        files.items.add(new File(['附件内容'], '备注.txt', { type: 'text/plain' }))

        element.dispatchEvent(
          new DragEvent('drop', { dataTransfer: files, bubbles: true }),
        )
      })

      await input.fill('验证小R消息背景')

      await panel.locator('.submit-button').click()

      await panel.getByText('读到了备注。', { exact: true }).waitFor()

      await message.getByText('备注.txt', { exact: true }).waitFor()

      for (const [name, filter] of [
        ['柔光磨砂', 'blur(8px) saturate(1.5)'],
        ['玻璃质感', 'blur(16px) saturate(1.8)'],
        ['默认', 'none'],
      ]) {
        await openSettings.click()

        await effects.getByRole('button', { name, exact: true }).click()

        await page.keyboard.press('Escape')

        await settings.waitFor({ state: 'hidden' })

        assert.equal(await message.evaluate((el) => getComputedStyle(el).backdropFilter), filter)
      }

      return
    }

    if (scenario === 'knowledge-capture') {
      const file = join(dir, '交付方案.pptx')
      const archive = createRequire(import.meta.url)('archiver')('zip')
      const stream = createWriteStream(file)
      const done = finished(stream)

      archive.pipe(stream)

      archive.append(
        '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:p><a:r><a:t>接口验收 &amp; 回滚演练</a:t></a:r></a:p></p:sld>',
        { name: 'ppt/slides/slide1.xml' },
      )

      await archive.finalize()

      await done

      gateway.knowledge.handle('knowledge.createNote', {
        category: 'work',
        section: '交付复盘',
        title: '已有复盘',
        markdown: '已有正文',
      })

      await page
        .getByRole('button', { name: '返回基础模式', exact: true })
        .click()

      await entry.click()

      await panel.locator('.submit-button').waitFor()
      const attach = async (includeText = false) =>
        panel
          .locator('.composer')
          .first()
          .evaluate(
            (element, { bytes, includeText }) => {
              const files = new DataTransfer()

              files.items.add(
                new File([new Uint8Array(bytes)], '交付方案.pptx', {
                  type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
                }),
              )

              if (includeText) {
                files.items.add(
                  new File(['回滚检查清单'], '检查清单.txt', {
                    type: 'text/plain',
                  }),
                )
              }

              element.dispatchEvent(
                new DragEvent('drop', { dataTransfer: files, bubbles: true }),
              )
            },
            { bytes: [...(await readFile(file))], includeText },
          )

      await attach()

      await panel.getByText('交付方案.pptx', { exact: true }).waitFor()
      const markdown =
        '## 验收结论\n\n- 确认接口结果\n- 完成 **回滚演练**\n\n来源为交付方案.pptx。'

      await submitFeature(
        'knowledge.capture',
        {
          destination: 'source:document',
          title: '交付方案分析',
          markdown,
        },
        '分析这个 PPT，把分析详细情况录入知识库',
      )
      const captureCard = panel.locator('.feature').filter({
        has: page.getByText('交付方案分析', { exact: true }),
      })
      const confirm = captureCard.getByText('确认录入知识库', { exact: true })
      const preview = captureCard.locator('.tiptap')

      await preview.locator('h2').getByText('验收结论').waitFor()

      await preview.locator('li strong').getByText('回滚演练').waitFor()
      const snapshot = () => gateway.knowledge.handle('knowledge.status', {})
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z74IAAAAASUVORK5CYII=',
        'base64',
      )
      const sourceEdit = '补充验收：归档前重新核对附件。'

      await preview.press('Control+End')

      await preview.press('Enter')

      await page.keyboard.insertText(sourceEdit + '复核记录。'.repeat(330))

      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 850 })
        const layout = await captureCard.evaluate((card) => {
          const body = card.querySelector('.rich-text-body')
          const actions = card.querySelector('.capture-actions')
          const right = (element) => element.getBoundingClientRect().right

          body.scrollTop = body.scrollHeight

          actions.scrollIntoView({ block: 'end' })

          return {
            scrollbarInset: right(card) - right(body),
            buttonInset: right(actions) - right(actions.lastElementChild),
            scrolled: body.scrollTop > 0,
          }
        })

        assert.ok(layout.scrollbarInset >= 0 && layout.scrollbarInset <= 2)

        assert.ok(layout.buttonInset >= 0 && layout.buttonInset <= 1)

        assert.ok(layout.scrolled, '长正文应在卡片内滚动')

        await capture('knowledge-capture-' + width)
      }

      await page.setViewportSize({ width: 1440, height: 850 })
      const fileChooser = page.waitForEvent('filechooser')

      await captureCard.getByLabel('添加图片', { exact: true }).click()

      await (
        await fileChooser
      ).setFiles({
        name: '验收截图.png',
        mimeType: 'image/png',
        buffer: png,
      })

      await preview.getByRole('img', { name: '验收截图.png' }).waitFor()

      assert.ok(
        !snapshot().sources.some(({ title }) => title === '交付方案分析'),
      )

      const failSave = t.mock.method(gateway.knowledge, 'capture', () => {
        throw new Error('测试写入失败，请重试')
      })

      await confirm.click()

      await panel.getByText('测试写入失败，请重试', { exact: true }).waitFor()

      await preview.getByRole('img', { name: '验收截图.png' }).waitFor()

      assert.match(await preview.innerText(), new RegExp(sourceEdit))

      assert.ok(
        !snapshot().sources.some(({ title }) => title === '交付方案分析'),
      )

      failSave.mock.restore()

      await confirm.click()

      await panel
        .getByText('已录入「资料库 / 文档资料」', { exact: true })
        .waitFor()
      const saved = snapshot().sources.find(
        ({ title }) => title === '交付方案分析',
      )

      assert.equal(saved.type, 'document')

      assert.equal(saved.format, 'markdown')

      assert.equal(saved.file, undefined)

      assert.deepEqual(
        gateway.knowledge.handle('knowledge.articleAttachments', {
          kind: 'source',
          id: saved.id,
        }),
        [],
      )

      const storedSource = gateway.knowledge.handle('knowledge.source', {
        id: saved.id,
      })

      assert.ok(storedSource.text.startsWith(markdown))

      assert.ok(storedSource.text.includes(sourceEdit))

      assert.equal(storedSource.images.length, 1)

      assert.ok(
        storedSource.text.includes(
          '![截图](./' + storedSource.images[0].id + ')',
        ),
      )

      assert.equal(
        gateway.knowledge.handle('knowledge.sourceImage', {
          id: saved.id,
          imageId: storedSource.images[0].id,
        }).data,
        png.toString('base64'),
      )

      await preview.locator('img[src^="data:image/png"]').waitFor()

      await attach(true)

      await panel.getByText('检查清单.txt', { exact: true }).waitFor()

      await submitFeature(
        'knowledge.capture',
        {
          destination: 'work',
          section: '交付复盘',
          title: '项目验收复盘',
          markdown: '## 复盘\n\n- 先执行回滚演练',
          saveAttachments: true,
        },
        '把这段项目验收复盘录入笔记，下一次先执行回滚演练，并保存两个原始附件',
      )
      const noteCard = panel.locator('.feature').filter({
        has: page.getByText('项目验收复盘', { exact: true }),
      })
      const confirmNote = noteCard.getByText('确认录入知识库', { exact: true })
      const notePreview = noteCard.locator('.tiptap')

      await notePreview.getByText('先执行回滚演练', { exact: true }).waitFor()

      await notePreview.press('Control+End')

      await notePreview.press('Enter')

      await page.keyboard.insertText('笔记补充说明')

      await notePreview.evaluate((body, encoded) => {
        const clipboardData = new DataTransfer()

        clipboardData.items.add(
          new File(
            [
              Uint8Array.from(atob(encoded), (character) =>
                character.charCodeAt(0),
              ),
            ],
            '粘贴截图.png',
            { type: 'image/png' },
          ),
        )

        body.dispatchEvent(
          new ClipboardEvent('paste', { bubbles: true, clipboardData }),
        )
      }, png.toString('base64'))

      await notePreview.getByRole('img', { name: '粘贴截图.png' }).waitFor()

      await confirmNote.click()

      await panel
        .getByText('已录入「笔记 / 项目与经历 / 交付复盘」，保留 2 个附件', {
          exact: true,
        })
        .waitFor()
      const note = snapshot().documents.find(
        ({ title }) => title === '项目验收复盘',
      )

      assert.equal(note.category, 'work')

      assert.equal(note.section, '交付复盘')

      const storedNote = gateway.knowledge.handle('knowledge.document', {
        id: note.id,
      })

      assert.match(storedNote.markdown, new RegExp('## 复盘'))

      assert.ok(storedNote.markdown.includes('笔记补充说明'))

      assert.equal(storedNote.images.length, 1)

      assert.equal(
        gateway.knowledge.handle('knowledge.noteImage', {
          id: note.id,
          imageId: storedNote.images[0].id,
        }).data,
        png.toString('base64'),
      )

      assert.equal(
        gateway.knowledge.handle('knowledge.articleAttachments', {
          kind: 'document',
          id: note.id,
        }).length,
        2,
      )

      await submitFeature(
        'knowledge.capture',
        {
          destination: 'work',
          title: '取消录入验收',
          markdown: '等待取消',
        },
        '把这段内容录入笔记',
      )
      const cancelledCard = panel.locator('.feature').filter({
        has: page.getByText('取消录入验收', { exact: true }),
      })
      const cancelledEditor = cancelledCard.locator(
        '.tiptap[contenteditable="true"]',
      )

      await cancelledEditor.fill('')

      await cancelledCard
        .getByText('请填写正文或添加图片', { exact: true })
        .waitFor()

      const cancelled = cancelledCard.getByText('确认录入知识库', {
        exact: true,
      })

      assert.equal(
        await cancelled.evaluate((button) =>
          button.getAttribute('aria-disabled'),
        ),
        'true',
      )

      await cancelledCard.getByText('取消', { exact: true }).click()

      await panel.getByText('已取消操作。', { exact: true }).waitFor()

      assert.ok(
        !snapshot().documents.some(({ title }) => title === '取消录入验收'),
      )

      await writeFile(glassFile, glassMarkup)

      await panel
        .locator('.composer')
        .first()
        .evaluate((element, html) => {
          const transfer = new DataTransfer()

          transfer.items.add(
            new File([html], 'GlassStudio.html', { type: 'text/html' }),
          )

          element.dispatchEvent(
            new DragEvent('drop', { dataTransfer: transfer, bubbles: true }),
          )
        }, glassMarkup)

      await panel.getByText('GlassStudio.html', { exact: true }).waitFor()
      const glassTask = {
        project: assistantWorkProject.id,
        agent: 'AI全栈',
        goal: '核对并归档玻璃效果',
        task: '只读核对上传的附件，读取玻璃源码并返回分析正文',
        acceptance: '从实际样式中核实模糊效果',
        showTaskCard: false,
        confirm: false,
        captureResult: true,
      }
      const confirmGlass = async (title) => {
        const card = panel.locator('.feature').filter({ hasText: title }).last()

        await card
          .locator('.tiptap')
          .getByText('液态玻璃效果', { exact: true })
          .waitFor()

        assert.equal(
          snapshot().sources.some((item) => item.title === title),
          false,
        )

        assert.equal(
          snapshot().documents.some((item) => item.title === title),
          false,
        )

        await card.locator('.feature-confirm').click()

        await card.getByText(new RegExp('已录入「')).waitFor()
      }

      await submitFeature(
        'project.task',
        glassTask,
        '分析附件的液态玻璃效果并保存到知识库',
      )

      await confirmGlass('附件玻璃分析')
      const importedGlass = snapshot().sources.find(
        ({ title }) => title === '附件玻璃分析',
      )

      assert.equal(importedGlass.type, 'document')

      assert.equal(
        gateway.knowledge.handle('knowledge.source', { id: importedGlass.id })
          .text,
        glassBody,
      )

      await submitFeature(
        'project.task',
        { ...glassTask, task: '只读检查并读取玻璃源码 ' + glassFile },
        '读取 ' + glassFile + ' 的液态玻璃效果，保存到笔记的交付复盘分组',
      )

      await confirmGlass('本机玻璃分析')
      const savedGlass = snapshot().documents.find(
        ({ title }) => title === '本机玻璃分析',
      )

      assert.equal(savedGlass.section, '交付复盘')

      assert.match(
        gateway.knowledge.handle('knowledge.document', { id: savedGlass.id })
          .markdown,
        new RegExp('backdrop-filter'),
      )

      await submitFeature('project.task', glassTask, glassFollowup)

      await confirmGlass('重用已有玻璃分析')
      const reusedGlass = snapshot().sources.find(
        ({ title }) => title === '重用已有玻璃分析',
      )

      assert.equal(
        gateway.knowledge.handle('knowledge.source', { id: reusedGlass.id })
          .text,
        glassBody,
      )

      assert.equal(
        assigned.filter(({ text }) => text.includes('读取玻璃源码')).length,
        2,
      )

      const beforeFailure = snapshot()

      await submitFeature(
        'project.task',
        { ...glassTask, task: '只读检查并读取不存在的玻璃源码' },
        '整理不存在的玻璃源文件并保存到知识库',
      )

      await panel.getByText('找不到指定的玻璃源文件', { exact: true }).waitFor()

      assert.deepEqual(snapshot().sources, beforeFailure.sources)

      assert.deepEqual(snapshot().documents, beforeFailure.documents)

      await submitFeature('knowledge.export', {}, '导出知识库')

      await panel.getByText('确认导出知识库', { exact: true }).click()

      await panel.getByText(new RegExp('已保存到电脑桌面')).waitFor()

      const exported = (await readdir(desktop)).find((name) =>
        name.endsWith('.zip'),
      )

      assert.ok(exported)

      const entries = await new Promise((done, fail) => {
        const names = []

        createRequire(import.meta.url)('yauzl').open(
          join(desktop, exported),
          (error, zip) => {
            if (error) {
              fail(error)

              return
            }

            zip.on('entry', ({ fileName }) => names.push(fileName))

            zip.once('error', fail)

            zip.once('end', () => done(names))
          },
        )
      })

      assert.ok(
        entries.some(
          (name) =>
            name.includes('/article-attachments/') &&
            name.endsWith('/检查清单.txt'),
        ),
      )

      await page.locator('.workspace-knowledge-toggle').click()

      const menu = page.locator('.workspace-feature-menu')

      await menu.getByRole('button', { name: '资料库', exact: true }).click()

      await page
        .locator('.knowledge-source-title[title="交付方案分析"]')
        .click()

      const detail = page.locator('.knowledge-preview [role="dialog"]')

      await detail.locator('.tiptap li strong').getByText('回滚演练').waitFor()

      await detail.locator('.tiptap img[src^="data:image/png"]').waitFor()

      await page.keyboard.press('Escape')

      await detail.waitFor({ state: 'hidden' })

      await menu
        .getByRole('button', { name: '笔记与复盘', exact: true })
        .click()

      await page
        .locator('.knowledge-entry')
        .filter({ hasText: '项目验收复盘' })
        .click()

      await detail.locator('.tiptap li').getByText('先执行回滚演练').waitFor()

      await detail.locator('.tiptap img[src^="data:image/png"]').waitFor()

      let revealed

      t.mock.method(
        gateway.knowledge,
        'revealArticleFile',
        async (path, selectFile) => {
          revealed = { path, selectFile }
        },
      )
      const attachments = detail.locator('.article-attachments')

      await attachments.getByText('检查清单.txt', { exact: true }).click()

      await attachments.getByText('回滚检查清单', { exact: true }).waitFor()

      await attachments.getByText('交付方案.pptx', { exact: true }).click()

      await attachments
        .getByText('已在电脑的文件管理器中打开所在目录并选中文件')
        .waitFor()

      assert.equal(revealed.selectFile, true)

      assert.deepEqual(await readFile(revealed.path), await readFile(file))

      return
    }

    if (selectedDirectory) {
      const input = panel.getByRole('textbox', { name: '任务输入' })
      const submit = panel.locator('.submit-button')
      const projectChat = page.locator(
        '.workspace-main > .single-screen-composer',
      )
      const projectInput = projectChat.getByRole('textbox', {
        name: '任务输入',
      })
      const basicMode = page.getByRole('button', {
        name: '返回基础模式',
        exact: true,
      })
      const omniMode = page.getByRole('button', {
        name: '开启小R全能模式',
        exact: true,
      })
      const directory = page.getByRole('button', { name: '查看工作目录' })
      const directoryMenu = page.getByRole('region', {
        name: '工作目录',
        exact: true,
      })
      const newConversation = page.locator('.omni-dock').getByRole('button', {
        name: '新对话',
        exact: true,
      })

      await panel
        .getByText('你好，我是小R同学', { exact: true })
        .waitFor({ timeout: 60000 })

      const moreButton = page.locator('.omni-dock').getByRole('button', {
        name: '会话设置',
        exact: true,
      })
      const details = page.getByRole('region', {
        name: '会话设置',
        exact: true,
      })

      const viewport = page.viewportSize()

      await page.setViewportSize({ width: 390, height: 740 })

      await moreButton.click()

      await details.locator('.model-settings-trigger').hover({ timeout: 2000 })

      await page.mouse.click(12, 140)

      await details.waitFor({ state: 'hidden' })

      await moreButton.click()

      await details.locator('.model-settings-trigger').click()
      const modelMenu = details.locator('.model-settings-panel')

      await modelMenu.waitFor()

      assert.ok(
        await page.evaluate(() =>
          document.elementFromPoint(12, 140)?.matches('.model-settings-dismiss'),
        ),
      )

      await page.mouse.click(12, 140)

      await modelMenu.waitFor({ state: 'hidden' })

      assert.equal(await details.isVisible(), false)

      await page.setViewportSize(viewport)

      await moreButton.click()

      await details.getByText('会话权限', { exact: true }).waitFor()
      const knowledgeSwitch = details.getByRole('switch', {
        name: '会话知识库',
        exact: true,
      })
      const knowledgeOff = knowledgeSwitch.and(
        details.locator('[aria-checked="false"]'),
      )
      const knowledgeIcon = moreButton.locator('.omni-dock-knowledge-icon')
      const originalMoreIcon = moreButton.locator('img[src$="/tool-settings.svg"]')

      await knowledgeOff.waitFor()

      await originalMoreIcon.waitFor()

      assert.equal(await knowledgeIcon.count(), 0)

      await knowledgeSwitch.hover()

      assert.equal(
        await knowledgeSwitch.evaluate(
          (element) => getComputedStyle(element).backgroundColor,
        ),
        'rgba(0, 0, 0, 0)',
      )

      t.mock.method(gateway.knowledge.embedding, 'status', () => ({
        status: 'ready',
        active: 'fixture',
      }))

      await knowledgeSwitch.click()

      await page
        .locator('.app-dialog-confirm')
        .filter({ hasText: new RegExp('^启用$') })
        .click()

      await details.waitFor({ state: 'hidden' })

      await moreButton.click()

      await knowledgeSwitch
        .and(details.locator('[aria-checked="true"]'))
        .waitFor()

      await knowledgeIcon.waitFor()

      assert.equal(await originalMoreIcon.count(), 1)
      const appearance = page.locator('.settings-dialog')
      const shell = panel.locator('.orbit-mark--animated #shell stop').nth(2)
      const shellColors = []
      const iconFilter = await originalMoreIcon.evaluate(
        (icon) => getComputedStyle(icon).filter,
      )

      await page.getByRole('button', { name: '打开设置', exact: true }).click()

      for (const name of ['青绿', '紫色']) {
        await appearance.getByRole('button', { name, exact: true }).click()

        assert.equal(
          await originalMoreIcon.evaluate((icon) => getComputedStyle(icon).filter),
          iconFilter,
        )

        shellColors.push(
          await shell.evaluate((stop) => getComputedStyle(stop).stopColor),
        )
      }

      assert.notEqual(shellColors[0], shellColors[1])

      await appearance.getByRole('button', { name: '默认蓝', exact: true }).click()

      await page.keyboard.press('Escape')

      await appearance.waitFor({ state: 'hidden' })

      await moreButton.click()

      await knowledgeSwitch.click()

      await knowledgeOff.waitFor()

      await originalMoreIcon.waitFor()

      assert.equal(await knowledgeIcon.count(), 0)

      assert.equal(await details.locator('[aria-label="更多"]').count(), 0)

      assert.equal(
        await page.getByRole('dialog', { name: '更多', exact: true }).count(),
        0,
      )

      await details.getByText('按任务确认', { exact: true }).waitFor()
      const review = details.locator('.permission-trigger')

      assert.equal(await review.locator('.permission-shield').count(), 1)

      await review.click()

      await details
        .locator('.permission-menu')
        .getByText('先核对再执行', { exact: true })
        .click()

      await review.getByText('先核对再执行', { exact: true }).waitFor()

      await review.click()

      await details
        .locator('.permission-menu')
        .getByText('按任务确认', { exact: true })
        .click()

      await review.getByText('按任务确认', { exact: true }).waitFor()

      await details.getByText('模型与参数', { exact: true }).waitFor()
      const context = details.getByRole('button', {
        name: '上下文用量 · 暂无统计',
      })

      await context.getByText('暂无统计', { exact: true }).waitFor()

      const guideBounds = await details.boundingBox()
      const moreBounds = await moreButton.boundingBox()
      const moreGap = moreBounds.y - guideBounds.y - guideBounds.height

      assert.ok(moreGap >= 0 && moreGap <= 22, String(moreGap))
      const rightOffset =
        guideBounds.x + guideBounds.width - moreBounds.x - moreBounds.width

      assert.ok(
        Math.abs(rightOffset) <= 4,
        JSON.stringify({ guideBounds, moreBounds }),
      )

      await capture('omni-assistant-more')

      const dockDots = page.locator('.omni-more-trigger .omni-dock-effort-dot')

      assert.equal(await dockDots.count(), 0)

      await details.locator('.model-settings-trigger').click()
      const modelPicker = details.locator('.model-settings-panel')

      await modelPicker
        .getByRole('button', { name: '测试执行模型', exact: true })
        .click()

      await dockDots.nth(1).waitFor()

      assert.equal(await dockDots.count(), 2)

      await modelPicker.getByRole('slider', { name: '思考强度' }).press('End')

      await dockDots.nth(1).and(page.locator('.is-current')).waitFor()

      await modelPicker
        .getByRole('button', { name: 'gpt-6.1-sol', exact: true })
        .click()

      await dockDots.first().waitFor({ state: 'detached' })

      await page.keyboard.press('Escape')

      await page.keyboard.press('Escape')

      await details.waitFor({ state: 'hidden' })

      await directory.locator('.omni-directory-avatar .orbit-mark').waitFor()

      await page.getByRole('button', { name: '打开设置', exact: true }).click()

      const settings = page.locator('.settings-dialog')

      await settings.locator('.settings-category[aria-label="小R同学"]').click()

      await settings.locator('.settings-category-avatar .orbit-mark').waitFor()

      await settings.getByRole('textbox', { name: '显示名称' }).fill('星星助手')
      const avatarFile = page.waitForEvent('filechooser')

      await settings.getByText('选择图片', { exact: true }).click()

      await (
        await avatarFile
      ).setFiles({
        name: '头像.png',
        mimeType: 'image/png',
        buffer: await readFile(
          'apps/mobile/src/static/icons/assistant-orbit.png',
        ),
      })

      await settings.locator('.avatar-preview .avatar').waitFor()

      await settings.locator('.settings-category-avatar .orbit-mark').waitFor()

      await settings.locator('.save-assistant-model').click()

      await settings.getByText('已保存', { exact: true }).waitFor()

      await settings.locator('.settings-category-avatar .avatar').waitFor()

      await page.keyboard.press('Escape')

      await settings.waitFor({ state: 'hidden' })

      await panel.getByText('你好，我是星星助手', { exact: true }).waitFor()

      assert.equal(
        await input.getAttribute('placeholder'),
        '和星星助手聊聊，或交代一件事…',
      )

      await directory.getByText('星星助手工作目录', { exact: true }).waitFor()

      await directory.locator('.omni-directory-avatar .avatar').waitFor()

      assert.ok(gateway.assistant.state().avatar?.id)

      await directory.click()

      await directoryMenu
        .getByRole('button', { name: '星星助手工作目录', exact: true })
        .locator('.omni-directory-avatar .avatar')
        .waitFor()

      await directoryMenu
        .getByRole('button', { name: selectedDirectory.name, exact: true })
        .locator('.app-icon')
        .waitFor()

      await page.keyboard.press('Escape')

      await capture('omni-assistant-home')

      assert.equal(await panel.locator('.choices').count(), 0)

      const composerSurface = panel.locator('.composer-input-surface')
      const emptyWidth = (await composerSurface.boundingBox()).width
      const layout = await page.evaluate(() => {
        const main = document
          .querySelector('.omni-assistant-home')
          .getBoundingClientRect()
        const content = document
          .querySelector('.omni-assistant-home .center')
          .getBoundingClientRect()
        const input = document
          .querySelector('.omni-assistant-home .composer-input-surface')
          .getBoundingClientRect()
        const directory = document
          .querySelector('.omni-directory-actions')
          .getBoundingClientRect()

        return {
          centerOffset: Math.abs(
            main.top + main.height / 2 - content.top - content.height / 2,
          ),
          horizontalOffset: Math.abs(
            main.left + main.width / 2 - input.left - input.width / 2,
          ),
          directoryGap: directory.top - input.bottom,
        }
      })

      assert.ok(layout.centerOffset <= 2, JSON.stringify(layout))

      assert.ok(layout.horizontalOffset <= 2, JSON.stringify(layout))

      assert.ok(
        layout.directoryGap >= 0 && layout.directoryGap <= 14,
        JSON.stringify(layout),
      )

      await input.fill('测试长文字换行和输入框宽度是否保持一致。'.repeat(80))

      await panel.locator('.composer-multiline').waitFor()

      assert.equal((await composerSurface.boundingBox()).width, emptyWidth)

      assert.ok(
        await input.evaluate((box) => box.scrollHeight > box.clientHeight),
      )

      await input.fill('2 加 3 等于几？')

      const imagePicker = page.waitForEvent('filechooser')

      await panel.getByRole('button', { name: '附件', exact: true }).click()

      await (
        await imagePicker
      ).setFiles({
        name: 'preview-layer.png',
        mimeType: 'image/png',
        buffer: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jg0YAAAAASUVORK5CYII=',
          'base64',
        ),
      })

      await panel.locator('.single-screen-attachments .image-card').waitFor()

      await submit.click()

      await panel.getByText('2 加 3 等于 5。', { exact: true }).waitFor()

      const first = gateway.assistant.state().turns.at(-1)

      assert.equal(first.text, '2 加 3 等于几？')

      assert.equal(assigned.length, 0)

      await page.setViewportSize({ width: 1366, height: 778 })
      const sentImage = panel.locator(
        '.log-frame [aria-label="预览 preview-layer.png"]',
      )
      const closeImage = page.locator('[aria-label="关闭图片预览"]')

      for (const fromTop of [true, false]) {
        await sentImage.click()

        await closeImage.waitFor()
        const closeBounds = await closeImage.boundingBox()

        assert.ok(closeBounds)

        await closeImage.click({
          position: {
            x: closeBounds.width / 2,
            y: fromTop ? 2 : closeBounds.height - 2,
          },
        })

        await closeImage.waitFor({ state: 'hidden' })
      }

      const lastParagraph = panel.getByText('回执最后一段。', { exact: true })

      await lastParagraph.waitFor({ state: 'attached' })
      const scrollSelector = '.log > .uni-scroll-view > .uni-scroll-view'
      const log = panel.locator(scrollSelector)
      const scrollBounds = await log.boundingBox()
      const inputBounds = await composerSurface.boundingBox()
      const dockBounds = await page.locator('.omni-dock-rail').boundingBox()

      assert.ok(
        scrollBounds.y + scrollBounds.height >=
          dockBounds.y + dockBounds.height,
      )

      await log.evaluate((node) => {
        node.scrollTop = node.scrollHeight / 2
      })

      for (const x of [
        dockBounds.x - 30,
        dockBounds.x + dockBounds.width + 30,
      ]) {
        const scrollStart = await log.evaluate((node) => node.scrollTop)

        await page.mouse.move(x, dockBounds.y + 12)

        await page.mouse.wheel(0, 180)

        await page.waitForFunction(
          ({ selector, start }) =>
            document.querySelector('.assistant ' + selector).scrollTop > start,
          { selector: scrollSelector, start: scrollStart },
        )
      }

      await capture('omni-assistant-scroll-sides')

      const jumpLatest = panel.getByRole('button', { name: '回到最新' })

      await jumpLatest.click()

      await jumpLatest.waitFor({ state: 'hidden' })
      const lastBounds = await lastParagraph.boundingBox()

      assert.ok(lastBounds.y >= scrollBounds.y)

      assert.ok(lastBounds.y + lastBounds.height <= inputBounds.y)

      await page.setViewportSize({ width: 390, height: 778 })
      const narrowLog = await log.boundingBox()
      const narrowInput = await composerSurface.boundingBox()

      assert.ok(narrowLog.y + narrowLog.height <= narrowInput.y + 1)

      await page.setViewportSize({ width: 1440, height: 850 })

      await directory.click()

      await directoryMenu.locator('.omni-menu-note').waitFor()

      await directoryMenu.getByRole('button', { name: '新聊天', exact: true }).waitFor()

      assert.equal(await directoryMenu.locator('.omni-directory-list button').count(), 0)

      await page.keyboard.press('Escape')

      await directoryMenu.waitFor({ state: 'hidden' })

      await newConversation.click()

      await panel.getByText('你好，我是星星助手', { exact: true }).waitFor()

      await input.fill('读一下备注')
      const picker = page.waitForEvent('filechooser')

      await page.getByRole('button', { name: '附件', exact: true }).click()

      await (
        await picker
      ).setFiles({
        name: '备注.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('保留选目录前添加的附件'),
      })

      await directory.click()

      await directoryMenu
        .getByRole('button', { name: selectedDirectory.name, exact: true })
        .click()

      await panel.waitFor({ state: 'hidden' })

      assert.equal(await projectInput.inputValue(), '读一下备注')

      assert.equal(
        await projectInput.getAttribute('placeholder'),
        '发条消息给项目会话…',
      )

      await projectChat.getByText('备注.txt', { exact: true }).waitFor()

      await page.waitForFunction(() => {
        const saved = JSON.parse(
          localStorage.getItem('coder:composer-drafts:v1') || '{}',
        )

        return Object.values(saved.drafts ?? {}).some(({ attachments }) =>
          attachments.some(
            ({ name, reference }) =>
              name === '备注.txt' && reference?.kind === 'h5',
          ),
        )
      })

      await capture('omni-project-draft')

      await directory.click()

      await directoryMenu
        .getByRole('button', { name: '星星助手工作目录', exact: true })
        .click()

      await input.waitFor()

      assert.equal(await input.inputValue(), '读一下备注')

      await panel.getByText('备注.txt', { exact: true }).waitFor()

      await submit.click()

      await panel.getByText('读到了备注。', { exact: true }).waitFor()

      const attachmentSession = gateway.assistant.state().turns.at(-1).session

      assert.notEqual(attachmentSession, first.session)

      assert.equal(assigned.length, 0)

      await newConversation.click()

      await directory.click()

      await directoryMenu
        .getByRole('button', { name: selectedDirectory.name, exact: true })
        .click()

      await projectInput.fill('读取项目下的待办.txt')

      await projectChat.locator('.submit-button').click()

      await page
        .locator('.chat-item')
        .getByText('读取项目下的待办.txt', { exact: true })
        .waitFor()

      assert.equal(assigned.length, 1)

      assert.equal(assigned[0].projectId, 'native-project')

      assert.equal(gateway.assistant.state().turns.at(-1).text, '读一下备注')

      const directoryButton = page.locator('.omni-dock').getByRole('button', {
        name: '工作目录',
        exact: true,
      })

      for (const trigger of [directoryButton, directory]) {
        await trigger.click()

        await directoryMenu
          .getByText(selectedDirectory.path, { exact: true })
          .waitFor()

        await directoryMenu.getByRole('button', { name: '新聊天', exact: true }).waitFor()

        assert.equal(
          await directoryMenu.locator('.omni-directory-list button').count(),
          0,
        )

        await page.keyboard.press('Escape')

        await directoryMenu.waitFor({ state: 'hidden' })
      }

      await basicMode.click()

      await omniMode.click()

      await projectInput.waitFor()

      await page
        .locator('.chat-item')
        .getByText('读取项目下的待办.txt', { exact: true })
        .waitFor()

      const library = page
        .locator('.omni-dock')
        .getByRole('button', { name: '知识库', exact: true })

      await library.click()

      await page.locator('.knowledge-page-header').waitFor()

      await page.getByRole('button', { name: '返回会话', exact: true }).click()

      await projectInput.waitFor()

      await page
        .locator('.chat-item')
        .getByText('读取项目下的待办.txt', { exact: true })
        .waitFor()

      assert.equal(assigned.length, 1)

      const history = page.getByRole('button', {
        name: '历史会话',
        exact: true,
      })
      const drawer = page.getByRole('region', { name: '历史会话' })
      const assistantHistory = drawer.locator('.omni-assistant-history')
      const assistantGroup = assistantHistory.locator('.omni-history-project')
      const expand = assistantHistory.getByRole('button', {
        name: '展开显示',
        exact: true,
      })
      const collapse = assistantHistory.getByRole('button', {
        name: '收起显示',
        exact: true,
      })
      const older = assistantHistory.getByRole('button', {
        name: '较早的小R会话 6',
        exact: true,
      })
      const pending = assistantHistory.getByRole('button', {
        name: '较早的小R会话 7 待确认',
        exact: true,
      })

      /** 关闭悬浮提示，腾出右侧历史面板的点击区域。 */
      async function dismissCompletionCards() {
        const notices = page.getByRole('button', {
          name: new RegExp('^关闭完成提示 '),
        })

        while (await notices.count()) {
          await notices.first().click()
        }
      }

      await dismissCompletionCards()

      await history.click()

      await assistantGroup.waitFor()

      assert.equal(await assistantGroup.getAttribute('aria-expanded'), 'false')

      assert.equal(await assistantHistory.getByRole('button').count(), 1)

      await assistantGroup.click()

      const longTitle = assistantHistory
        .locator('.omni-history-thread .ellipsis')
        .filter({ hasText: '第二行 第三行' })
      const collapsedAssistant = assistantGroup.and(
        assistantHistory.locator('[aria-expanded="false"]'),
      )

      await longTitle.waitFor()

      assert.equal(await assistantGroup.getAttribute('aria-expanded'), 'true')

      assert.equal(await longTitle.getAttribute('title'), longAssistantTitle)

      assert.ok(
        await longTitle.evaluate((label) => {
          const style = getComputedStyle(label)

          return (
            !label.textContent.includes('\n') &&
            label.scrollWidth > label.clientWidth &&
            label.clientHeight <= Math.ceil(parseFloat(style.lineHeight)) &&
            style.textOverflow === 'ellipsis'
          )
        }),
      )

      await expand.waitFor()

      const assistantDirectory = drawer.getByRole('button', {
        name: '星星助手工作目录',
        exact: true,
      })

      await assistantDirectory.waitFor()

      assert.equal(
        await assistantDirectory.getAttribute('aria-expanded'),
        'false',
      )

      assert.equal(
        await assistantHistory.locator('.omni-history-thread').count(),
        6,
      )

      assert.equal(await older.count(), 0)

      await pending.waitFor()

      await expand.click()

      await older.waitFor()

      await collapse.click()

      await older.waitFor({ state: 'detached' })

      await expand.click()

      await drawer
        .getByRole('button', { name: '关闭历史会话', exact: true })
        .click()

      await drawer.waitFor({ state: 'hidden' })

      await history.click()

      await collapsedAssistant.waitFor()

      await assistantGroup.click()

      await expand.waitFor()

      assert.equal(await older.count(), 0)

      await assistantHistory
        .getByRole('button', { name: '读一下备注', exact: true })
        .click()

      await panel.getByText('读到了备注。', { exact: true }).waitFor()

      await drawer.waitFor({ state: 'hidden' })

      const assistantMessage = panel
        .locator('.mine')
        .getByText('读一下备注', { exact: true })

      await input.fill('窄屏继续和小R聊')
      const turnsBeforeSwitch = gateway.assistant.state().turns.length

      await basicMode.click()

      await assistantMessage.waitFor()

      assert.equal(await panel.count(), 1)

      assert.equal(
        await panel.locator('textarea:visible').inputValue(),
        '窄屏继续和小R聊',
      )

      await omniMode.click()

      await assistantMessage.waitFor()

      assert.equal(await panel.count(), 1)

      assert.equal(await input.inputValue(), '窄屏继续和小R聊')

      assert.equal(gateway.assistant.state().turns.length, turnsBeforeSwitch)

      assert.equal(assigned.length, 1)

      for (const width of [1366, 390]) {
        await page.setViewportSize({ width, height: 778 })
        const composerBounds = await composerSurface.boundingBox()
        const controlsBounds = await panel
          .locator('.omni-directory-controls')
          .boundingBox()
        const offset =
          controlsBounds.x +
          controlsBounds.width / 2 -
          (composerBounds.x + composerBounds.width / 2)

        assert.ok(Math.abs(offset) <= 1, `${width}px 窗口中偏移 ${offset}px`)
      }

      await library.click()

      await page.locator('.knowledge-page-header').waitFor()

      await library.click()

      await assistantMessage.waitFor()

      await page.setViewportSize({ width: 390, height: 700 })

      const messages = await panel.locator('.mine').evaluateAll((items) =>
        items.map((item) => {
          const { left, right } = item.getBoundingClientRect()

          return left >= 0 && right <= innerWidth
        }),
      )

      assert.deepEqual(messages, [true])

      await capture('omni-assistant-narrow')

      await page.getByRole('button', { name: '打开设置', exact: true }).click()

      await settings
        .locator('.settings-category[aria-label="星星助手"]')
        .click()

      await settings.getByRole('textbox', { name: '显示名称' }).fill('')

      await settings
        .locator('.avatar-setting')
        .getByText('恢复默认', { exact: true })
        .click()

      await settings.locator('.save-assistant-model').click()

      await settings.getByText('已保存', { exact: true }).waitFor()

      await settings.locator('.settings-category-avatar .orbit-mark').waitFor()

      await page.keyboard.press('Escape')

      await settings.waitFor({ state: 'hidden' })

      await directory.getByText('小R同学工作目录', { exact: true }).waitFor()

      await directory.locator('.omni-directory-avatar .orbit-mark').waitFor()

      await t.test(
        '小R运行时可从底栏开新对话，结果分别回到各自会话',
        async () => {
          await submit.click()

          await panel.getByText('窄屏继续和小R聊', { exact: true }).waitFor()

          await panel.getByText('正在思考', { exact: true }).waitFor()

          await dismissCompletionCards()

          await history.click()

          await assistantHistory
            .getByRole('button', { name: new RegExp('^读一下备注.*运行中') })
            .waitFor()

          assert.equal(
            await assistantGroup.getAttribute('aria-expanded'),
            'true',
          )

          await page.keyboard.press('Escape')

          await drawer.waitFor({ state: 'hidden' })

          await directory.click()

          await directoryMenu.locator('.omni-menu-note').waitFor()

          await directoryMenu.getByRole('button', { name: '新聊天', exact: true }).waitFor()

          assert.equal(
            await directoryMenu.locator('.omni-directory-list button').count(),
            0,
          )

          await page.keyboard.press('Escape')

          await directoryMenu.waitFor({ state: 'hidden' })

          await newConversation.click()

          await panel.getByText('窄屏继续和小R聊', { exact: true }).waitFor({
            state: 'hidden',
          })

          assert.equal(await input.inputValue(), '')

          const pendingTurn = gateway.assistant
            .state(attachmentSession)
            .turns.at(-1)

          assert.equal(pendingTurn.text, '窄屏继续和小R聊')

          assert.ok(!pendingTurn.reply && !pendingTurn.error)

          await input.fill('同时运行的任务')

          await submit.click()

          await panel.getByText('同时运行的任务', { exact: true }).waitFor()

          const next = gateway.assistant.state().turns.at(-1)

          assert.equal(next.text, '同时运行的任务')

          assert.notEqual(next.session, attachmentSession)

          parallelReply.resolve()

          await panel.getByText('并行任务已完成', { exact: true }).waitFor()

          attachmentReply.resolve()

          await page
            .getByRole('button', { name: '关闭完成提示 读一下备注', exact: true })
            .waitFor()

          await dismissCompletionCards()

          await history.click()

          await assistantGroup.waitFor()

          if (
            (await assistantGroup.getAttribute('aria-expanded')) === 'false'
          ) {
            await assistantGroup.click()
          }

          await assistantHistory
            .getByRole('button', { name: new RegExp('^读一下备注') })
            .click()

          await panel
            .getByText('原会话的任务已完成。', { exact: true })
            .waitFor()

          assert.equal(
            await panel.getByText('并行任务已完成', { exact: true }).count(),
            0,
          )
        },
      )

      await history.click()

      const projectGroup = drawer.getByRole('button', {
        name: selectedDirectory.name,
        exact: true,
      })

      if ((await projectGroup.getAttribute('aria-expanded')) === 'false') {
        await projectGroup.click()
      }

      const projectMessage = '读取项目下的待办.txt'

      await drawer
        .getByRole('button', { name: projectMessage, exact: true })
        .click()

      const sentMessage = page
        .locator('.chat-item')
        .getByText(projectMessage, { exact: true })

      await sentMessage.waitFor()

      await basicMode.click()

      await sentMessage.waitFor()

      await omniMode.click()

      await projectInput.waitFor()

      await sentMessage.waitFor()

      return
    }

    await page
      .getByRole('button', { name: '返回基础模式', exact: true })
      .click()

    await entry.waitFor({ timeout: 60000 })

    await entry.click()

    if (scenario === 'task-routing') {
      const baselineProjectLists = projectLists
      const args = {
        project: '小R工作目录',
        goal: '查询内存占用',
        agent: 'AI全栈',
        task: '读取当前内存用量',
        acceptance: '返回用量和总量，未改动任何系统设置',
        showTaskCard: false,
      }

      feature = { id: 'settings.read', args: { group: 'resources' } }

      await panel.locator('textarea').first().fill('看一下内存 占用')

      await panel.locator('.submit-button').click()

      await panel
        .locator('.task-progress')
        .getByText('已派发，正在等待执行回执。', { exact: false })
        .first()
        .waitFor()
      const finishMemory = await memoryReceipt.promise
      const originalTask = gateway.assistant.state().turns.at(-1)

      await entry.getByText('运行中', { exact: true }).waitFor()

      assert.equal(
        gateway.assistant.state().turns.at(-1).feature.status,
        'running',
      )

      assert.equal(
        await panel
          .getByText('测试回执：已读取内存占用', { exact: false })
          .count(),
        0,
      )

      assert.equal(await panel.locator('.feature').count(), 0)

      await panel
        .locator('button,uni-button')
        .filter({ hasText: '查看执行会话' })
        .waitFor()

      const workGroup = page.locator(
        '[aria-controls="assistant-workspace-sessions"]',
      )
      const workRunning = workGroup.getByRole('img', {
        name: '工作目录有任务正在执行',
      })

      await workRunning.waitFor()

      assert.equal(await workGroup.getAttribute('aria-expanded'), 'false')

      const omniPage = await browser.newPage({
        viewport: { width: 1200, height: 720 },
      })

      omniPage.setDefaultTimeout(12000)

      const omniAssistant = omniPage.locator('.workspace-main > .assistant')
      const progressButton = omniPage.getByRole('button', {
        name: '会话进展',
        exact: true,
      })
      const progressPanel = omniPage.getByRole('region', {
        name: '项目进展',
      })
      const openExecution = omniAssistant.getByText('查看执行会话', {
        exact: true,
      })

      await omniPage.goto(url.href)

      await progressButton.click()

      await progressPanel.getByText('项目进展', { exact: true }).waitFor()

      const runningRows = progressPanel.locator('.omni-task')
      const runningDirectory = runningRows.filter({
        hasNot: omniPage.getByText('小R会话', { exact: true }),
      })
      const assistantProgress = (turn) => {
        const session = gateway.assistant
          .state(turn.session)
          .activeSessions.find(({ id }) => id === turn.session)

        assert.ok(session)

        return runningRows.filter({
          has: omniPage.getByText(session.title.trim().split('\n', 1)[0], {
            exact: true,
          }),
        })
      }

      await runningRows.first().getByText('?R会话', { exact: true }).waitFor()

      await runningDirectory.locator('.loading-orbit').waitFor()

      await runningDirectory.getByText('运行中', { exact: true }).waitFor()

      assert.match(
        await runningDirectory.innerText(),
        new RegExp('工作目录[\\s\\S]*运行中'),
      )

      assert.equal(await runningRows.count(), 2)

      await omniAssistant
        .getByText('你好，我是小R同学', { exact: true })
        .waitFor()

      publishMemoryProgress()

      const latestText = runningRows
        .first()
        .locator('.omni-task-progress')
        .filter({ hasText: '正在核对可用内存' })

      await latestText.waitFor()

      await runningDirectory
        .getByText('正在核对可用内存', { exact: false })
        .waitFor()
      const progressText = await latestText.innerText()

      await progressPanel
        .getByRole('button', { name: new RegExp('看一下内存') })
        .click()

      await omniAssistant
        .locator('.task-progress')
        .getByText(progressText, { exact: true })
        .waitFor()

      const footer = await omniAssistant
        .locator('.task-progress-footer')
        .evaluate((node) => {
          const bounds = node.getBoundingClientRect()
          const status = node
            .querySelector('.task-progress-status')
            .getBoundingClientRect()
          const actions = node
            .querySelector('.mixed-message-actions')
            .getBoundingClientRect()

          return {
            right: bounds.right - status.right,
            statusTop: status.top,
            statusBottom: status.bottom,
            actionsTop: actions.top,
            actionsBottom: actions.bottom,
          }
        })

      assert.ok(
        Math.abs(footer.right) <= 1 &&
          footer.statusTop < footer.actionsBottom &&
          footer.actionsTop < footer.statusBottom,
      )

      await openExecution.click()

      await omniAssistant.waitFor({ state: 'hidden' })

      await progressPanel.waitFor({ state: 'hidden' })

      await progressButton.click()

      await progressPanel
        .getByRole('button', { name: new RegExp('看一下内存') })
        .click()

      await omniAssistant
        .getByText('看一下内存 占用', { exact: true })
        .waitFor()

      if (!(await panel.isVisible())) {
        await entry.click()
      }

      const guidanceInput = panel.locator('textarea').first()

      await guidanceInput.fill('顺便算一下内存使用百分比')

      await guidanceInput.evaluate(
        (element, { image, pdf }) => {
          const files = new DataTransfer()
          const bytes = Uint8Array.from(atob(image), (char) =>
            char.charCodeAt(0),
          )

          files.items.add(
            new File([bytes], '内存截图.png', { type: 'image/png' }),
          )

          files.items.add(
            new File([pdf], '采样说明.pdf', { type: 'application/pdf' }),
          )

          element
            .closest('.composer')
            .dispatchEvent(
              new DragEvent('drop', { dataTransfer: files, bubbles: true }),
            )
        },
        { image: guidanceImage, pdf: guidancePdf },
      )

      await panel.locator('.submit-button').click()

      await panel.getByText(new RegExp('已发给.*正在执行的任务')).waitFor()

      assert.equal(
        gateway.assistant.state(originalTask.session).lastCompletion,
        undefined,
      )

      assert.deepEqual(guidanceCalls, [
        '用户补充要求：\n顺便算一下内存使用百分比',
      ])

      assert.equal(assigned.length, 1)

      assert.ok(
        gateway.workspace.history.conversations
          .get(originalTask.feature.task.threadId)
          .turns.at(-1)
          .items.some(
            ({ text, attachments }) =>
              text === guidanceCalls[0] &&
              attachments?.[0]?.name === '内存截图.png',
          ),
      )

      const log = panel.locator('.log > .uni-scroll-view > .uni-scroll-view')
      const readingPosition = await log.evaluate((node) => node.scrollTop)

      finishMemory()

      await panel
        .getByText('测试回执：已读取内存占用', { exact: false })
        .first()
        .waitFor()

      await panel
        .getByText('已按补充要求计算内存使用率，结果为 50%。', { exact: false })
        .first()
        .waitFor()

      const afterReceipt = await log.evaluate(async (node) => {
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        )

        return {
          top: node.scrollTop,
          bottom: node.scrollHeight - node.clientHeight,
        }
      })

      assert.ok(afterReceipt.bottom > readingPosition + 100)

      assert.equal(
        afterReceipt.top,
        readingPosition,
        '任务完成应保留小R会话阅读位置',
      )

      const layout = await panel
        .locator('.turn')
        .first()
        .evaluate((turn) => {
          const progress = turn
            .querySelector('.task-progress')
            .getBoundingClientRect()
          const reply = turn.querySelector('.answer').getBoundingClientRect()

          return { progressBottom: progress.bottom, replyTop: reply.top }
        })

      assert.ok(layout.progressBottom <= layout.replyTop)

      const completed = gateway.assistant
        .state()
        .turns.find(({ id }) => id === originalTask.id)

      assert.equal(completed.feature.status, 'completed')

      assert.equal(
        gateway.assistant.state(originalTask.session).lastCompletion?.session,
        originalTask.session,
      )

      assert.equal(completed.feature.call.args.project, assistantWorkProject.id)

      assert.equal(completed.feature.task.projectId, assistantWorkProject.id)

      assert.equal(
        gateway.workspace.history.conversations.get(
          completed.feature.task.threadId,
        ).projectId,
        assistantWorkProject.id,
      )

      assert.equal(projectLists, baselineProjectLists)

      assert.equal(
        await page.evaluate(
          () =>
            JSON.parse(uni.getStorageSync('coder:preferences:v1')).cliProvider,
        ),
        source.id,
      )

      assert.equal(completed.feature.task.execution.provider, source.id)

      assert.equal(claims.length, 1)

      assert.equal(claims[0].automatic, true)

      assert.equal(claims[0].modelProvider, source.id)

      assert.equal(assigned.length, 1)

      assert.equal(await panel.locator('.feature').count(), 0)

      await workRunning.waitFor({ state: 'hidden' })

      assert.equal(await workGroup.getAttribute('aria-expanded'), 'false')

      await entry.getByText('已完成', { exact: true }).waitFor()

      await capture('assistant-completed')

      await page.locator('.new-chat').first().click()

      await panel.waitFor({ state: 'hidden' })

      await page.setViewportSize({ width: 390, height: 844 })

      await page.locator('.workspace.compact').waitFor()

      const openSidebar = page.locator(
        '.menu-toggle[aria-label="打开项目侧栏"]',
      )

      await openSidebar.click()

      await entry.getByText('已完成', { exact: true }).waitFor()

      await page.waitForFunction(
        () =>
          document.querySelector('#workspace-sidebar').getBoundingClientRect()
            .left >= 0,
      )

      await capture('assistant-completed-narrow')

      await entry.click()

      await panel
        .getByText('已按补充要求计算内存使用率，结果为 50%。', { exact: false })
        .first()
        .waitFor()

      await openSidebar.click()

      await entry
        .getByText('已完成', { exact: true })
        .waitFor({ state: 'hidden' })

      await entry.click()

      await panel.getByText('你好，我是小R同学，今天想做点什么？').waitFor()

      assert.deepEqual(
        gateway.assistant
          .state(originalTask.session)
          .turns.map(({ text }) => text),
        [originalTask.text, '顺便算一下内存使用百分比'],
      )

      await page.setViewportSize({ width: 1440, height: 850 })

      await page.locator('.workspace.expanded').waitFor()

      await workGroup.click()

      await page
        .locator('#assistant-workspace-sessions .thread-button')
        .filter({ hasText: '查看本机当前内存占用' })
        .waitFor()

      const confirmed = await ask(
        'project.task',
        {
          ...args,
          goal: '规划下载文件整理工具',
          agentReason: '需要设计文件分类逻辑和验证步骤。',
          task: '写出按类型整理下载文件的工具方案和验证步骤',
          acceptance: '提供可核对的工具方案和验证步骤',
          showTaskCard: true,
          confirm: true,
        },
        '帮我创建一个整理下载文件的工具。',
      )

      assert.equal(
        gateway.assistant.state().turns.at(-1).feature.status,
        'pending',
      )

      assert.equal(claims.length, 1)

      assert.equal(assigned.length, 1)

      await panel.getByText('选择理由', { exact: true }).waitFor()

      const placement = await confirmed.evaluate((button) => ({
        previousText: button.previousElementSibling?.textContent.trim(),
        previousRight: button.previousElementSibling?.getBoundingClientRect().right,
        confirmLeft: button.getBoundingClientRect().left,
        confirmRight: button.getBoundingClientRect().right,
        actionsRight: button.parentElement?.getBoundingClientRect().right,
      }))

      assert.equal(placement.previousText, '取消')

      assert.ok(placement.previousRight <= placement.confirmLeft)

      assert.ok(Math.abs(placement.confirmRight - placement.actionsRight) <= 1)

      const pendingTurn = gateway.assistant.state().turns.at(-1)
      const pendingRow = assistantProgress(pendingTurn)
      const pendingStatus = pendingRow.locator('.omni-task-status')

      if (!(await progressPanel.isVisible())) {
        await progressButton.click()
      }

      await progressPanel.waitFor()

      await pendingStatus.getByText('待确认', { exact: true }).waitFor()

      const titleBounds = await pendingRow
        .locator('.omni-task-name')
        .boundingBox()
      const badgeBounds = await pendingStatus.boundingBox()
      const lineBounds = await pendingRow.locator('.omni-task-line').boundingBox()

      assert.ok(titleBounds.y >= lineBounds.y + lineBounds.height)

      assert.ok(badgeBounds.y >= lineBounds.y)

      assert.ok(
        badgeBounds.y + badgeBounds.height <= lineBounds.y + lineBounds.height + 1,
      )

      assert.ok(
        Math.abs(
          lineBounds.x + lineBounds.width - badgeBounds.x - badgeBounds.width,
        ) <= 1,
      )

      await pendingRow.screenshot({
        path: resolve('.cache/assistant-workspace/assistant-progress-pending.png'),
      })

      await pendingRow.click()

      await omniAssistant.locator('.feature-confirm').waitFor()

      if (!(await progressPanel.isVisible())) {
        await progressButton.click()
      }

      await confirmed.click()

      await panel.getByText('查看项目会话', { exact: true }).waitFor()

      await pendingStatus.getByText('运行中', { exact: true }).waitFor()

      assert.equal(
        await pendingStatus.getByText('待确认', { exact: true }).count(),
        0,
      )

      const taskTurn = panel.locator('.turn').last()
      const taskStatus = taskTurn.locator('.task-progress-status')
      const progressEntries = taskTurn.locator('.progress-entry')
      const projectProgress = taskTurn.getByRole('button', {
        name: '项目进展',
        exact: true,
      })
      const projectTimeline = taskTurn.locator('.task-progress-content')
      const highlightedEntries = taskTurn.locator(
        '.progress-entry.workspace-surface-control',
      )

      await taskStatus.locator('.running-reply .markdown-html > p').waitFor()

      assert.equal(await projectProgress.getAttribute('aria-expanded'), 'true')

      assert.equal(await highlightedEntries.count(), 1)

      assert.equal(
        await taskTurn.locator('.progress-step.running > .workspace-surface-control').count(),
        1,
      )
      const backgrounds = await progressEntries.evaluateAll((entries) =>
        entries.map((entry) => {
          const style = getComputedStyle(entry)

          return style.backgroundImage !== 'none' || style.backgroundColor !== 'rgba(0, 0, 0, 0)'
        }),
      )

      assert.deepEqual(backgrounds, backgrounds.map((_, index) => index === backgrounds.length - 1))

      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 850 })
        const layout = await taskTurn.evaluate((turn) => {
          const bounds = (selector) =>
            turn.querySelector(selector).getBoundingClientRect()
          const center = ({ top, height }) => top + height / 2
          const button = bounds('.task-open-conversation')
          const running = bounds('.feature-running')
          const original = bounds('.task-progress-footer .toggle-presentation')
          const copy = bounds('.task-progress-footer .message-copy-button')
          const status = bounds('.task-progress-status .markdown-html > p')
          const spinner = bounds('.task-progress-status .loading-orbit--inline')

          return {
            buttonAboveRunning: center(button) - center(running),
            statusAboveOriginal: center(status) - center(original),
            spinnerAboveCopy: center(spinner) - center(copy),
            rightEdgeDifference:
              button.right - bounds('.task-progress-status').right,
            cardGap: button.left - running.right,
            progressGap: status.left - copy.right,
          }
        })

        assert.ok(
          Math.abs(layout.buttonAboveRunning) <= 1,
          JSON.stringify(layout),
        )

        assert.ok(
          Math.abs(layout.statusAboveOriginal) <= 1 &&
            Math.abs(layout.spinnerAboveCopy) <= 1,
          JSON.stringify(layout),
        )

        assert.ok(
          Math.abs(layout.rightEdgeDifference) <= 1,
          JSON.stringify(layout),
        )

        assert.ok(
          layout.cardGap >= 0 && layout.progressGap >= 0,
          JSON.stringify(layout),
        )

        await taskStatus.scrollIntoViewIfNeeded()

        await capture('assistant-running-task-layout-' + width)
      }

      await page.setViewportSize({ width: 1440, height: 850 })
      const finishPlan = await planReceipt.promise

      finishPlan()

      await page.waitForFunction(
        () => !document.querySelector('.assistant .feature-running'),
      )

      assert.equal(
        gateway.assistant.state().turns.at(-1).feature.status,
        'completed',
      )

      assert.equal(claims.length, 2)

      await projectTimeline.waitFor({ state: 'hidden' })

      assert.equal(await projectProgress.getAttribute('aria-expanded'), 'false')

      await projectProgress.press('Enter')

      await projectTimeline.waitFor()

      await projectTimeline
        .getByText('需要设计文件分类逻辑和验证步骤。', { exact: false })
        .waitFor()

      await projectTimeline.getByText('已完成', { exact: true }).waitFor()

      const focusStyle = await projectProgress.evaluate((element) => {
        const style = getComputedStyle(element)

        return {
          focused: element.matches(':focus-visible'),
          border: style.borderTopWidth,
          outline: style.outlineStyle,
        }
      })

      assert.deepEqual(focusStyle, {
        focused: true,
        border: '0px',
        outline: 'none',
      })

      const timelineId = await projectTimeline.getAttribute('id')

      await page.waitForFunction((id) => {
        const timeline = document.getElementById(id)

        return (
          timeline &&
          timeline.scrollHeight - timeline.clientHeight - timeline.scrollTop <= 2
        )
      }, timelineId)

      await taskTurn.locator('.task-progress').screenshot({
        animations: 'disabled',
        path: resolve('.cache/assistant-workspace/assistant-progress-expanded.png'),
      })

      await projectProgress.click()

      await projectTimeline.waitFor({ state: 'hidden' })

      assert.equal(await highlightedEntries.count(), 0)

      assert.equal(claims[1].automatic, undefined)

      assert.equal(assigned.length, 2)

      assert.equal(await workGroup.getAttribute('aria-expanded'), 'true')

      const taskLayout = await panel
        .locator('.turn')
        .last()
        .evaluate((turn) => {
          const dispatch = turn
            .querySelector('.feature')
            .getBoundingClientRect()
          const progress = turn
            .querySelector('.task-progress')
            .getBoundingClientRect()
          const reply = turn.querySelector('.answer').getBoundingClientRect()

          return {
            dispatchBottom: dispatch.bottom,
            progressTop: progress.top,
            progressBottom: progress.bottom,
            replyTop: reply.top,
          }
        })

      assert.ok(taskLayout.dispatchBottom <= taskLayout.progressTop)

      assert.ok(taskLayout.progressBottom <= taskLayout.replyTop)

      const taskReply = taskTurn.locator('.answer')

      await taskReply
        .locator('.mixed-answer')
        .getByText('方案步骤', { exact: true })
        .waitFor()

      const completedPlan = omniPage.getByRole('button', {
        name: '查看已完成小R会话 帮我创建一个整理下载文件的工具。',
        exact: true,
      })

      await completedPlan.waitFor()
      const completedExecution = omniPage.getByRole('button', {
        name: new RegExp('^查看已完成会话 .*规划下载文件整理工具'),
      })

      await completedExecution.waitFor()

      const notice = await completedPlan.boundingBox()
      const header = await omniPage.locator('.omni-header').boundingBox()

      assert.ok(notice.x > header.x + header.width / 2)

      assert.ok(notice.y >= header.y + header.height)

      await completedPlan.click()

      await completedPlan.waitFor({ state: 'hidden' })

      const reopenedTimeline = omniAssistant.getByRole('button', {
        name: '项目进展',
        exact: true,
      })

      assert.equal(await reopenedTimeline.getAttribute('aria-expanded'), 'false')

      const completedResult = omniAssistant.locator('.answer .mixed-answer')

      await completedResult.getByText('交付文件', { exact: true }).waitFor()

      await completedResult
        .getByText('D:\\下载\\整理方案.md', { exact: true })
        .waitFor()

      await completedResult
        .getByText('先确认文件类型', { exact: true })
        .waitFor()

      await completedResult.getByText('按类型归档', { exact: true }).waitFor()

      assert.doesNotMatch(
        await completedResult.innerText(),
        new RegExp('"type"'),
      )

      assert.equal(
        await taskTurn
          .locator('.feature')
          .getByText('方案步骤', { exact: false })
          .count(),
        0,
      )

      await page.locator('.settings-trigger').click()

      const settings = page.locator('.settings-dialog')

      await settings.locator('.settings-category[aria-label="功能"]').click()

      const mixed = settings.locator('[role="switch"][aria-label="混排答复"]')

      assert.equal(await mixed.getAttribute('aria-checked'), 'true')

      await mixed.press('Space')

      assert.equal(await mixed.getAttribute('aria-checked'), 'false')

      await settings.locator('[aria-label="关闭设置"]').click()

      await taskReply
        .locator('.markdown')
        .getByText('方案步骤', { exact: false })
        .first()
        .waitFor()

      assert.equal(await taskReply.locator('.mixed-answer').count(), 0)

      feature = { id: 'settings.read', args: { group: 'resources' } }

      await panel.locator('textarea').first().fill('查看资源监控设置')

      await panel.locator('.submit-button').click()

      await panel.getByText('查看设置 · 已完成', { exact: true }).waitFor()

      assert.equal(
        gateway.assistant.state().turns.at(-1).feature.call.id,
        'settings.read',
      )

      assert.equal(assigned.length, 2)

      await writeFile(taskFile, '会议时间为下午两点')

      for (const [message, expected, restriction = ''] of [
        [
          '读取 ' + taskFile + ' 的内容',
          '会议时间为下午两点',
          '，不修改、不删除任何文件。',
        ],
        ['把 ' + taskFile + ' 里的会议时间改为下午三点', '会议时间为下午三点'],
      ]) {
        const before = assigned.length
        const previousClaims = claims.length

        await submitFeature(
          'project.task',
          {
            ...args,
            goal: '核对会议时间',
            task: message + restriction,
            acceptance: '读回并返回待办文件内容',
          },
          message,
        )

        const last = panel.locator('.turn').last()

        await last
          .getByText('测试回执：' + expected, { exact: false })
          .first()
          .waitFor()

        assert.equal(await last.locator('.feature').count(), 0)

        assert.equal(assigned.length, before + 1)

        assert.equal(claims.length, previousClaims + 1)

        assert.equal(claims.at(-1).automatic, true)

        assert.equal(
          gateway.assistant.state().turns.at(-1).feature.status,
          'completed',
        )

        assert.equal(await readFile(taskFile, 'utf8'), expected)
      }

      const beforeWeather = assigned.length
      const beforeClaims = claims.length
      const weather = {
        ...args,
        goal: '查询沈阳市今日天气',
        task: '搜索并打开可信来源，注明数据来源链接和发布时间。',
        acceptance: '覆盖气温、天气现象和风力。',
        confirm: false,
      }

      await submitFeature('project.task', weather, '沈阳市今日天气')
      const last = panel.locator('.turn').last()

      await last
        .getByText('测试回执：沈阳天气已核对来源和发布时间。', { exact: false })
        .first()
        .waitFor()

      assert.equal(await last.locator('.feature').count(), 0)

      assert.equal(assigned.length, beforeWeather + 1)

      assert.equal(claims.length, beforeClaims + 1)

      assert.equal(claims.at(-1).automatic, true)

      assert.equal(
        gateway.assistant.state().turns.at(-1).feature.task.projectId,
        assistantWorkProject.id,
      )

      await ask(
        'project.task',
        { ...weather, task: '核对后将预报放到官网首页', confirm: true },
        '把沈阳市今日天气放到官网首页',
      )

      assert.equal(
        gateway.assistant.state().turns.at(-1).feature.status,
        'pending',
      )

      assert.equal(assigned.length, beforeWeather + 1)

      assert.equal(claims.length, beforeClaims + 1)

      const cancelledTurn = gateway.assistant.state().turns.at(-1)
      const cancelledRow = assistantProgress(cancelledTurn)

      if (!(await progressPanel.isVisible())) {
        await progressButton.click()
      }

      await cancelledRow
        .locator('.omni-task-status')
        .getByText('待确认', { exact: true })
        .waitFor()

      await last.locator('.feature .actions').getByText('取消').click()

      await last.getByText('已取消操作。').waitFor()

      await cancelledRow.waitFor({ state: 'detached' })

      assert.equal(await progressPanel.getByText('待确认', { exact: true }).count(), 0)

      assert.equal(
        gateway.assistant.state(cancelledTurn.session).turns.at(-1).feature
          .status,
        'cancelled',
      )

      await omniPage.close()

      assert.equal(assigned.length, beforeWeather + 1)

      const plainWeather = panel.locator('.turn').nth(-2)

      await plainWeather
        .locator('.markdown')
        .getByText('沈阳天气来源')
        .waitFor()

      assert.equal(await plainWeather.locator('.mixed-answer').count(), 0)

      await page.locator('.settings-trigger').click()

      await settings.locator('.settings-category[aria-label="功能"]').click()

      await mixed.press('Space')

      assert.equal(await mixed.getAttribute('aria-checked'), 'true')

      await settings.locator('[aria-label="关闭设置"]').click()

      await submitFeature('project.task', weather, '再查一次沈阳市今日天气')

      await last.locator('.mixed-answer').getByText('沈阳天气来源').waitFor()

      assert.equal(await last.locator('.feature').count(), 0)

      assert.equal(assigned.length, beforeWeather + 2)

      assert.equal(claims.length, beforeClaims + 2)

      const beforeFallback = assigned.length
      const claimsBeforeFallback = claims.length
      const input = panel.locator('textarea').first()

      await input.fill('你是什么大模型 详细点')

      await panel.locator('.submit-button').click()

      await last.getByText('本轮选定的模型', { exact: false }).waitFor()

      assert.equal(await last.locator('.feature').count(), 0)

      assert.equal(assigned.length, beforeFallback)

      await input.fill('你都知道什么')

      await panel.locator('.submit-button').click()

      await last.locator('.task-progress').waitFor()

      const finishFallback = await fallbackReceipt.promise
      const pendingFallback = gateway.assistant.state().turns.at(-1)

      assert.equal(pendingFallback.feature.status, 'running')

      assert.equal(pendingFallback.feature.task.projectId, assistantWorkProject.id)

      assert.equal(pendingFallback.feature.call.args.showTaskCard, false)

      assert.equal(pendingFallback.feature.call.args.confirm, false)

      assert.equal(await last.locator('.feature').count(), 0)

      assert.equal(await last.getByText(fallbackReply, { exact: true }).count(), 0)

      assert.ok(assigned.at(-1).text.includes('用户原话：你都知道什么'))

      finishFallback()

      await last.getByText(fallbackReply, { exact: true }).waitFor()

      const completedFallback = gateway.assistant.state().turns.at(-1)

      assert.equal(completedFallback.id, pendingFallback.id)

      assert.equal(completedFallback.feature.status, 'completed')

      assert.equal(assigned.length, beforeFallback + 1)

      assert.equal(claims.length, claimsBeforeFallback + 1)

      return
    }

    if (scenario === 'directories') {
      const parent = join(dir, 'Project')
      const first = join(parent, '503-候选一')
      const second = join(parent, '503-候选二')
      const location = join(parent, '503....')
      const missing = join(parent, '没有这个目录…')
      const customName = '我的 503 项目'

      await mkdir(first, { recursive: true })

      await mkdir(second)

      const input = panel.locator('textarea').first()
      const candidates = panel.locator('.directory-options').last()
      const options = candidates.locator('.directory-option')
      const nameInput = panel.getByRole('textbox', {
        name: '项目名称',
        exact: true,
      })
      const confirm = panel
        .locator('.feature .actions')
        .getByText('加入项目列表', { exact: true })

      /** 向小 R 提交需要查找的项目目录。
       * @param hint 用户消息里的目录线索。
       */
      const submit = async (hint) => {
        feature = { id: 'project.register', args: { location: hint } }

        await input.fill(hint + ' 写到项目列表')

        await panel.locator('.submit-button').click()
      }

      await submit(location)

      await candidates.getByText(first, { exact: true }).waitFor()

      await candidates.getByText(second, { exact: true }).waitFor()

      assert.equal(registry.projectForPath(first), undefined)

      assert.equal(registry.projectForPath(second), undefined)

      assert.deepEqual(
        await options.evaluateAll((nodes) =>
          nodes.map((node) => getComputedStyle(node).borderTopLeftRadius),
        ),
        ['8px', '8px'],
      )

      await options.filter({ hasText: first }).click()

      assert.equal(await nameInput.inputValue(), '503-候选一')

      await capture('project-directories-wide')

      await panel
        .locator('.feature .actions')
        .getByText('取消', { exact: true })
        .click()

      await panel.getByText('已取消操作。', { exact: true }).waitFor()

      await page.setViewportSize({ width: 390, height: 844 })

      await submit(location)

      await candidates.getByText(second, { exact: true }).waitFor()

      assert.deepEqual(
        await options.evaluateAll((nodes) =>
          nodes.map((node) => ({
            radius: getComputedStyle(node).borderTopLeftRadius,
            fits: node.scrollWidth <= node.clientWidth,
          })),
        ),
        [
          { radius: '8px', fits: true },
          { radius: '8px', fits: true },
        ],
      )

      await options.filter({ hasText: second }).click()

      assert.equal(await nameInput.inputValue(), '503-候选二')

      assert.equal(registry.projectForPath(second), undefined)

      await nameInput.fill('   ')

      assert.notEqual(await confirm.getAttribute('disabled'), null)

      await nameInput.press('Enter')

      assert.equal(registry.projectForPath(second), undefined)

      await nameInput.fill('  ' + customName + '  ')

      await capture('project-directories-narrow')

      await confirm.click()

      await panel.getByText('已加入项目列表。', { exact: true }).waitFor()

      assert.equal(
        gateway.assistant.state().turns.at(-1).feature.status,
        'completed',
      )

      const persisted = new ProjectRegistry([], join(dir, 'projects.json'))

      assert.equal(persisted.projectForPath(first), undefined)

      assert.equal(persisted.projectForPath(second)?.name, customName)

      const otherProject = join(dir, 'Other', '503-同名项目')

      await mkdir(otherProject, { recursive: true })

      registry.add(otherProject, '503-同名项目')

      /** 向小 R 提交项目改名请求。
       * @param project 用户提供的项目名或关键词。
       */
      const requestRename = async (project) => {
        feature = { id: 'project.rename', args: { project } }

        await input.fill('给 ' + project + ' 项目改名')

        await panel.locator('.submit-button').click()
      }

      await requestRename('503')

      const renameOptions = panel.locator('.directory-options').last()

      await renameOptions.getByText('503-同名项目', { exact: true }).waitFor()

      await renameOptions.getByText(customName, { exact: true }).waitFor()

      assert.equal(
        await panel.getByRole('textbox', { name: '新项目名称' }).count(),
        0,
      )

      await panel
        .locator('.feature .actions')
        .getByText('取消', { exact: true })
        .click()

      await requestRename(customName)

      const renameInput = panel.getByRole('textbox', {
        name: '新项目名称',
        exact: true,
      })

      await renameInput.waitFor()

      assert.equal(await renameInput.inputValue(), '')

      const renamed = 'CodeR 主项目'
      const originalDirectory = registry.projectForPath(second)

      assert.ok(originalDirectory)

      assert.equal(await renameInput.isVisible(), true)

      await renameInput.fill('  ' + renamed + '  ')

      await panel
        .locator('.feature .actions')
        .getByText('确认改名', { exact: true })
        .click()

      await panel.getByText('项目名称已更新。', { exact: true }).waitFor()

      assert.equal(registry.projectForPath(second)?.name, renamed)

      assert.equal(
        registry.projectForPath(second)?.path,
        originalDirectory?.path,
      )

      assert.ok(registry.projectForPath(second))

      assert.equal((await stat(second)).isDirectory(), true)

      assert.equal(
        new ProjectRegistry([], join(dir, 'projects.json')).projectForPath(
          second,
        )?.name,
        renamed,
      )

      await panel
        .locator('.feature .detail')
        .filter({ hasText: renamed })
        .waitFor()

      await submit(location)

      await candidates.getByText(first, { exact: true }).waitFor()
      const moved = join(parent, '移走的目录')

      await rename(first, moved)

      await options.filter({ hasText: first }).click()

      await confirm.click()

      await panel.getByText('添加目录未完成。', { exact: true }).waitFor()

      assert.equal(registry.projectForPath(first), undefined)

      await rename(moved, first)

      await submit(first)

      await nameInput.waitFor()

      assert.equal(await nameInput.inputValue(), '503-候选一')

      await nameInput.press('Enter')

      await panel
        .locator('.feature .detail')
        .filter({ hasText: first })
        .waitFor()

      assert.equal(registry.projectForPath(first)?.name, '503-候选一')

      await submit(missing)

      await panel.getByText('没找到符合的文件夹。', { exact: false }).waitFor()

      assert.deepEqual((await readdir(parent)).sort(), [
        '503-候选一',
        '503-候选二',
      ])

      await page.setViewportSize({ width: 1440, height: 850 })

      await page.locator('.project-name').filter({ hasText: renamed }).waitFor()

      const fixtureFile = join(second, '保留.txt')

      await writeFile(fixtureFile, '原项目文件')
      const removalDialog = page.locator('.app-dialog')
      const removalCard = panel
        .locator('.feature-confirm')
        .filter({ hasText: '核对项目' })
      const removeArgs = { project: renamed }
      const removeText = '移除这个项目 ' + renamed

      await submitFeature('project.remove', removeArgs, removeText)

      await removalCard.click()

      await removalDialog
        .getByText('目录：' + second, { exact: false })
        .waitFor()

      assert.equal(
        gateway.assistant.state().turns.at(-1).feature.status,
        'pending',
      )

      assert.ok(registry.list().some(({ id }) => id === originalDirectory.id))

      await removalDialog.locator('.app-dialog-cancel').click()

      await removalCard.waitFor({ state: 'hidden' })

      assert.equal(
        gateway.assistant.state().turns.at(-1).feature.status,
        'cancelled',
      )

      assert.ok(registry.list().some(({ id }) => id === originalDirectory.id))

      await page.setViewportSize({ width: 390, height: 844 })

      await submitFeature('project.remove', { project: second }, removeText)

      await removalCard.click()

      await removalDialog
        .getByText('文件和历史会话会保留', { exact: false })
        .waitFor()

      await page.screenshot({
        animations: 'disabled',
        path: resolve('.cache/assistant-workspace/project-removal-narrow.png'),
      })

      await removalDialog.locator('.app-dialog-confirm').click()

      await panel.getByText('移除项目 · 已完成', { exact: true }).waitFor()

      assert.equal(
        gateway.assistant.state().turns.at(-1).feature.status,
        'completed',
      )

      assert.equal(await readFile(fixtureFile, 'utf8'), '原项目文件')

      const savedRegistry = new ProjectRegistry([], join(dir, 'projects.json'))

      assert.ok(
        !savedRegistry.list().some(({ id }) => id === originalDirectory.id),
      )

      assert.equal(
        savedRegistry.projectForPath(second)?.id,
        originalDirectory.id,
      )

      assert.ok(
        savedRegistry.list().some(({ name }) => name === '503-同名项目'),
      )

      await page.setViewportSize({ width: 1440, height: 850 })

      await page
        .locator('.project-name')
        .filter({ hasText: '503-候选一' })
        .waitFor()

      assert.equal(
        await page
          .locator('.project-name')
          .filter({ hasText: renamed })
          .count(),
        0,
      )

      return
    }

    if (scenario === 'tool') {
      await submitFeature(
        'project.task',
        {
          project: assistantWorkProject.id,
          goal: '制作工具并读取最新资料',
          agent: 'AI全栈',
          task: '开发资料读取工具',
          acceptance: '读取最新资料',
          toolDraft: true,
          useTool: true,
        },
        toolRequest,
      )

      const authorization = panel.getByText('授权「资料读取工具」', {
        exact: true,
      })

      await authorization.waitFor()

      assert.equal(
        gateway.assistant.state().turns.at(-1).feature.task.block,
        'toolAuthorization',
      )

      await page.setViewportSize({ width: 390, height: 844 })

      await page.locator('.workspace.compact').waitFor()

      await authorization.click()

      assert.equal(await panel.isVisible(), true)
      const secret = page.locator('input[type="password"]:visible').last()

      await secret.waitFor()

      await page.getByText('保存资料授权', { exact: true }).waitFor()

      await capture('tool-authorization-narrow')

      await secret.fill('wrong-fixture-credential')

      await page.getByText('保存资料授权', { exact: true }).click()

      await page.getByText('口令无效', { exact: true }).waitFor()

      assert.equal(
        gateway.assistant.state().turns.at(-1).feature.task.block,
        'toolAuthorization',
      )

      await secret.fill('browser-fixture-credential')

      await page.getByText('保存资料授权', { exact: true }).click()

      await panel.getByText('实际调用结果：最新资料', { exact: true }).waitFor()

      assert.equal(
        gateway.assistant.state().turns.at(-1).feature.status,
        'completed',
      )

      assert.equal(
        assigned.filter(({ text }) => text.includes('开发资料读取工具')).length,
        1,
      )

      assert.doesNotMatch(
        JSON.stringify(gateway.assistant.state()),
        new RegExp('browser-fixture-credential'),
      )

      await capture('tool-authorization-result')

      return
    }

    const input = panel.locator('textarea').first()

    await input.fill('读取附件测试')

    await input.evaluate((element) => {
      const files = new DataTransfer()

      files.items.add(
        new File(['附件正文'], 'test.txt', { type: 'text/plain' }),
      )
      const bytes = Uint8Array.from(
        atob(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jg0YAAAAASUVORK5CYII=',
        ),
        (character) => character.charCodeAt(0),
      )

      files.items.add(new File([bytes], 'test.png', { type: 'image/png' }))

      element
        .closest('.composer')
        .dispatchEvent(
          new DragEvent('drop', { dataTransfer: files, bubbles: true }),
        )
    })

    await panel.getByText('test.txt', { exact: true }).waitFor()

    await panel.locator('.submit-button').click()

    await t.test(
      '宽屏和窄屏点击小R都进入最新的运行中会话，历史仍可选中较早的会话',
      async () => {
        const runningSession = page
          .locator('.assistant-session')
          .filter({ hasText: '读取附件测试' })
        const historyToggle = page.locator('.assistant-history-toggle')
        const runningBadge = '[aria-label="运行中"]'

        await entry.locator(runningBadge).waitFor()

        await historyToggle.click()

        await runningSession.locator(runningBadge).waitFor()

        assert.equal(await historyToggle.locator(runningBadge).count(), 0)

        await entry.click()

        await panel.getByText('读取附件测试', { exact: true }).waitFor()

        await panel.locator('[aria-label="新对话"]').click()

        await input.fill('同时运行的任务')

        await panel.locator('.submit-button').click()

        const parallelSession = page
          .locator('.assistant-session')
          .filter({ hasText: '同时运行的任务' })

        await parallelSession.locator(runningBadge).waitFor()

        await runningSession.locator(runningBadge).waitFor()

        await capture('assistant-running-sessions')

        await runningSession.click()

        await panel.getByText('读取附件测试', { exact: true }).waitFor()

        await page.setViewportSize({ width: 390, height: 844 })

        await page.locator('.workspace.compact').waitFor()

        await page.locator('.menu-toggle[aria-label="打开项目侧栏"]').click()

        await entry.locator(runningBadge).waitFor()

        await runningSession.locator(runningBadge).waitFor()

        await parallelSession.locator(runningBadge).waitFor()

        await page.waitForFunction(
          () =>
            document.querySelector('#workspace-sidebar').getBoundingClientRect()
              .left >= 0,
        )

        await capture('assistant-running-sessions-narrow')

        await entry.click()

        await panel.getByText('同时运行的任务', { exact: true }).waitFor()

        await page.setViewportSize({ width: 1440, height: 850 })

        await page.locator('.workspace.expanded').waitFor()

        await page.locator('.new-chat').first().click()

        await panel.waitFor({ state: 'hidden' })

        await entry.getByText('运行中', { exact: true }).waitFor()

        await entry.click()

        await panel.getByText('同时运行的任务', { exact: true }).waitFor()

        await runningSession.click()

        await panel.getByText('正在思考', { exact: true }).waitFor()

        attachmentReply.resolve()

        await panel.getByText('已读取图片和文件', { exact: true }).waitFor()

        await runningSession.locator(runningBadge).waitFor({ state: 'hidden' })

        await parallelSession.locator(runningBadge).waitFor()

        await entry.locator(runningBadge).waitFor()

        parallelReply.resolve()

        await parallelSession.locator(runningBadge).waitFor({ state: 'hidden' })

        await entry.locator(runningBadge).waitFor({ state: 'hidden' })
      },
    )

    await panel.locator('.context-control').waitFor()

    await capture('assistant-attachments')

    await panel.locator('[aria-label="新对话"]').click()

    assert.equal(
      await panel.locator('.context-control, .assistant-notice').count(),
      0,
    )

    const toggleReview = async () => {
      await panel.locator('[aria-label="更多"]').click()
      const menu = panel.locator('[role="dialog"][aria-label="更多"]')

      await menu.locator('[aria-label="切换任务确认方式"]').click()

      await menu.locator('[aria-label="关闭"]').click()
    }

    await toggleReview()

    await (
      await ask(
        'thread.open',
        {
          project: '不存在的项目',
          thread: '接口设计',
        },
        '打开不存在的项目里的接口设计',
      )
    ).click()

    await panel
      .locator('.feature')
      .getByText('没有找到相关项目，换个关键词试试。')
      .waitFor()

    await capture('assistant-session-error')

    await panel.locator('[aria-label="新对话"]').click()

    assert.equal(
      await panel
        .locator('.assistant-notice, .context-control, .feature')
        .count(),
      0,
    )

    for (const [message, guide, expected] of [
      [
        '把我收起来的那段对话找回来',
        'thread.restore',
        '打开「设置」→「归档会话」',
      ],
      ['帮我把界面换成手绘风格', '', '还没有对应的功能'],
    ]) {
      feature = guide

      await panel.locator('textarea').first().fill(message)

      await panel.locator('.submit-button').click()

      await panel.getByText(expected).waitFor()

      assert.equal(await panel.locator('.feature').count(), 0)
    }
    const agent = { name: '周报整理', instructions: '梳理每周重点。' }

    await submitFeature('agent.create', agent, '创建周报整理智能体')

    await panel.getByText(new RegExp('已创建智能体「周报整理」')).waitFor()

    assert.equal(
      await panel.locator('.turn').last().locator('.feature').count(),
      0,
    )
    const findAgent = (name) =>
      gateway.promptLibrary
        .read()
        .library.categories.find((row) => row.name === name)
    const original = findAgent(agent.name)

    assert.equal(original.autoCreated, true)

    await (
      await ask(
        'agent.update',
        { agent: agent.name, newName: '周报助手', append: '列出待办。' },
        '周报整理改成周报助手，补充列出待办',
      )
    ).click()

    await panel.getByText(new RegExp('已修改智能体「周报助手」')).waitFor()
    const edited = findAgent('周报助手')

    assert.equal(edited.id, original.id)

    assert.equal(edited.autoCreated, true)

    assert.equal(edited.instructions, '梳理每周重点。\n列出待办。')
    const draft = {
      name: 'daily-report',
      description: '日报整理',
      body: '列出今日工作。',
    }
    const target = { skill: draft.name }

    await submitFeature('skill.create', draft, '新增一个整理日报的技能')

    await panel.getByText(new RegExp('已新增 daily-report')).waitFor()

    assert.equal(
      await panel.locator('.turn').last().locator('.feature').count(),
      0,
    )
    const skill = (await gateway.skills.list()).skills.find(
      (row) => row.name === draft.name,
    )

    assert.equal(skill.source, 'shared')

    await submitFeature(
      'skill.create',
      { ...draft, body: '不同内容' },
      '再建同名日报技能',
    )

    await panel.getByText('同名技能已存在', { exact: true }).waitFor()

    assert.equal(gateway.skills.read(skill.id).body.trim(), draft.body)

    await (
      await ask('skill.list', { query: '日报' }, '找一下日报相关技能')
    ).click()

    await panel.getByText(new RegExp('查询技能 · 已完成')).waitFor()

    assert.match(
      gateway.assistant.state().turns.at(-1).feature.detail,
      new RegExp('daily-report'),
    )

    await (
      await ask(
        'skill.update',
        { ...target, append: '记录明日计划。' },
        '日报技能增加明日计划',
      )
    ).click()

    await page.getByText('确认修改', { exact: true }).last().click()

    await panel.getByText(new RegExp('已修改 daily-report')).waitFor()

    assert.match(
      gateway.skills.read(skill.id).body,
      new RegExp('列出今日工作。[\\s\\S]*记录明日计划'),
    )

    await (await ask('skill.read', target, '查看日报技能')).click()

    await panel.getByText(new RegExp('查看技能 · 已完成')).waitFor()

    assert.match(
      gateway.assistant.state().turns.at(-1).feature.detail,
      new RegExp('记录明日计划'),
    )

    await (await ask('skill.delete', target, '删除日报技能')).click()

    await page.getByText('确认删除', { exact: true }).last().click()

    await panel.getByText(new RegExp('已移入回收目录 daily-report')).waitFor()

    assert.equal((await gateway.skills.list()).skills.length, 0)
    const note = {
      title: '验收记录',
      section: '研发复盘',
      markdown: '签收编号 2938',
    }
    const confirm = await ask(
      'note.add',
      note,
      '记笔记，分类研发复盘，签收编号 2938',
    )

    await capture('note')

    await confirm.click()

    await panel.getByText('已保存到「研发复盘」').waitFor()
    const documents = () =>
      gateway.knowledge.handle('knowledge.status', {}).documents
    const saved = documents().find((item) => item.section === note.section)

    assert.ok(saved)

    assert.match(
      gateway.knowledge.handle('knowledge.document', { id: saved.id }).markdown,
      new RegExp('签收编号 2938'),
    )

    await (await ask('knowledge.export', {}, '导出知识库')).click()

    await panel.getByText(new RegExp('已保存到电脑桌面')).waitFor()
    const zip = (await readdir(desktop)).find((name) => name.endsWith('.zip'))

    assert.ok(zip)

    gateway.knowledge.handle('knowledge.deleteDocument', { id: saved.id })

    assert.ok(!documents().some((item) => item.id === saved.id))
    const choose = await ask('knowledge.import', {}, '导入知识库')
    const picker = page.waitForEvent('filechooser')

    await choose.click()

    await (await picker).setFiles(join(desktop, zip))

    await page.getByText('确认导入', { exact: true }).last().click()

    await panel.getByText(new RegExp('知识库已还原')).waitFor()

    assert.ok(documents().some((item) => item.section === note.section))
    const project = '电商项目'

    await navigate('project.add', { name: project }, '添加项目电商项目')
    const added = registry.list().find((item) => item.name === project)

    assert.equal(added.path, join(dir, project))
    const history = gateway.workspace.history
    const record = history.create(added.id, { provider: 'codex' })
    const previousThread = history.create(added.id, { provider: 'codex' })

    previousThread.name = '已有项目会话'

    history.save(previousThread)

    record.name = '缓存讨论'

    history.save(record)
    const thread = record.name

    await navigate('chat.new', {}, '新聊天')

    await navigate('thread.new', { project }, '电商项目新会话')

    await navigate(
      'thread.open',
      { project, thread },
      '进入电商项目的' + thread,
    )

    await (
      await ask(
        'thread.archive',
        { project, thread },
        '归档电商项目的' + thread,
      )
    ).click()

    await panel.getByText(new RegExp('可在设置的归档会话中恢复')).waitFor()

    assert.equal(history.conversations.get(record.id).archived, true)

    const projectGroup = page.locator('.project-group').filter({
      has: page.locator('.project-toggle').filter({ hasText: project }),
    })
    const projectToggle = projectGroup.locator('.project-toggle')

    if ((await projectToggle.getAttribute('aria-expanded')) === 'false') {
      await projectToggle.click()
    }

    const projectThreads = projectGroup.locator('.thread-button')

    await projectThreads.first().getByText(previousThread.name).waitFor()

    if (!(await panel.isVisible())) {
      await entry.click()
    }

    const historyGroup = page.locator('.assistant-sessions')
    const projectsLabel = page.locator('.section-label')

    assert.ok(
      (await historyGroup.boundingBox()).y <
        (await projectsLabel.boundingBox()).y,
    )

    const task = {
      project,
      goal: '写一个贪吃蛇游戏并运行',
      agent: 'AI全栈',
      task: '实现贪吃蛇游戏',
      acceptance: '可以打开并操作游戏',
    }

    await panel.locator('[aria-label="新对话"]').click()
    const taskRequest = '电商项目内写一个贪吃蛇游戏并运行'
    const submit = await ask('project.task', task, taskRequest)

    const pendingSession = page
      .locator('.assistant-session')
      .filter({ hasText: taskRequest })

    await pendingSession.getByText('待确认', { exact: true }).waitFor()

    await page.locator('.new-chat').first().click()

    await panel.waitFor({ state: 'hidden' })

    await entry.getByText('待确认', { exact: true }).waitFor()

    await pendingSession.click()

    await submit.waitFor()

    const card = panel.locator('.feature').last()
    const editors = card.locator('.task-editor')
    const agentSelect = card
      .getByRole('button', { name: '智能体', exact: true })
      .first()
    const agentMenu = card.getByRole('listbox', { name: '智能体', exact: true })

    await editors.locator('.tiptap').nth(1).waitFor()

    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 850 })

      for (const editor of await editors.all()) {
        await editor.scrollIntoViewIfNeeded()

        const {
          cardColor,
          editorColor,
          height,
          toolbarBottom,
          bodyTop,
          right,
        } = await editor.evaluate((element) => {
          const toolbar = element.querySelector('.rich-text-toolbar')
          const input = element.querySelector('.tiptap')

          return {
            cardColor: getComputedStyle(element.closest('.feature'))
              .backgroundColor,
            editorColor: getComputedStyle(element).backgroundColor,
            height: input.clientHeight,
            toolbarBottom: toolbar.getBoundingClientRect().bottom,
            bodyTop: input.getBoundingClientRect().top,
            right: element.getBoundingClientRect().right,
          }
        })

        assert.notEqual(editorColor, cardColor)

        assert.notEqual(editorColor, 'rgba(0, 0, 0, 0)')

        assert.ok(height >= (width > 640 ? 100 : 88))

        assert.ok(toolbarBottom <= bodyTop)

        assert.ok(right <= width)
      }

      await capture('task-editors-' + width)

      await agentSelect.click()

      await agentMenu.waitFor()

      await agentMenu.evaluate((menu) =>
        Promise.all(
          menu.getAnimations().map((animation) => animation.finished),
        ),
      )
      const bounds = await agentMenu.boundingBox()

      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width)

      assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 850)

      await capture('task-agent-menu-' + width)

      await page.keyboard.press('Escape')

      await agentMenu.waitFor({ state: 'hidden' })
    }

    const chooseModel = async (name) => {
      await card.getByRole('button', { name: new RegExp('^会话模型') }).click()
      const picker = page.getByRole('dialog', { name: '会话模型' })

      await picker.getByRole('button', { name }).click()

      await picker.press('Escape')

      await picker.waitFor({ state: 'hidden' })
    }

    await card
      .getByRole('textbox', { name: '目标' })
      .first()
      .fill('编辑后的目标')

    await agentSelect.click()

    await agentMenu
      .getByRole('option', { name: '周报助手', exact: true })
      .click()

    await agentMenu.waitFor({ state: 'hidden' })

    assert.equal((await agentSelect.innerText()).trim(), '周报助手')

    await card
      .locator('[contenteditable="true"][aria-label="任务"]')
      .first()
      .fill('编辑后的任务')

    await card
      .locator('[contenteditable="true"][aria-label="验收"]')
      .first()
      .fill('编辑后的验收')

    await chooseModel(new RegExp('^测试执行模型'))

    const access = card.getByRole('button', { name: '访问权限', exact: true })

    assert.match(await access.innerText(), new RegExp('完全访问'))

    await access.click()

    await card.getByRole('option', { name: '操作前询问', exact: true }).click()

    assert.match(await access.innerText(), new RegExp('操作前询问'))

    await capture('team-confirm')

    assert.equal(assigned.length, 0)

    await submit.click()

    await panel.getByText(new RegExp('当前模型额度不足或已限流')).waitFor()

    assert.equal(assigned.length, 2)
    const blockedTask = gateway.assistant.state().turns.at(-1).feature.task
    const dispatchedThread = history.conversations.get(blockedTask.threadId)

    await page.setViewportSize({ width: 1440, height: 850 })

    await projectThreads
      .first()
      .getByText(dispatchedThread.name, { exact: true })
      .waitFor()

    const listing = await gateway.workspace.handle(
      'codex',
      'thread.list',
      { projectId: added.id },
      { threads: new Set(), authenticated: true },
    )

    assert.deepEqual(
      listing.threads.map(({ id }) => id),
      [dispatchedThread.id, previousThread.id],
    )

    assert.equal(blockedTask.permissionMode, 'ask')

    assert.equal(
      history.conversations.get(blockedTask.threadId).permissionMode,
      'ask',
    )

    assert.equal(native.permissionMode, 'ask')

    assert.equal(blockedTask.block, 'quota')

    assert.equal(blockedTask.checkpoint.index, 1)
    const continueTask = card
      .locator('uni-button,button')
      .filter({ hasText: '换模型并继续' })

    assert.ok(
      await continueTask.evaluate(
        (button) =>
          button.hasAttribute('disabled') ||
          button.classList.contains('uni-button-disabled'),
      ),
    )

    await card
      .getByRole('button', { name: new RegExp('^更换执行模型') })
      .click()
    const recovery = page.getByRole('dialog', { name: '更换执行模型' })

    await recovery
      .getByRole('button', { name: new RegExp('^gpt-6\\.1-sol') })
      .click()

    await recovery.press('Escape')

    await recovery.waitFor({ state: 'hidden' })

    await capture('quota-recovery')

    await continueTask.click()

    await panel.getByText('各步已通过小R验收。').waitFor()

    assert.equal(assigned.length, 3)

    assert.match(
      assigned[0].settings.customInstructions,
      new RegExp('周报助手'),
    )

    assert.match(assigned[0].text, new RegExp('编辑后的目标'))

    assert.match(assigned[0].text, new RegExp('编辑后的任务'))

    assert.match(assigned[0].text, new RegExp('编辑后的验收'))

    assert.deepEqual(
      assigned.map(({ model, effort }) => [model, effort]),
      [
        ['workspace-alternate', 'low'],
        ['workspace-alternate', 'low'],
        ['gpt-6.1-sol', 'high'],
      ],
    )

    assert.match(assigned[2].text, new RegExp('只补做未完成的内容'))

    assert.match(
      assigned[1].settings.customInstructions,
      new RegExp('游戏验收员'),
    )

    assert.match(assigned[1].text, new RegExp('启动并验证按键'))
    const taskTurn = gateway.assistant.state().turns.at(-1)
    const taskRecord = history.conversations.get(taskTurn.feature.task.threadId)

    assert.equal(taskRecord.projectId, added.id)

    assert.equal(taskRecord.id, blockedTask.threadId)

    assert.equal(taskRecord.turns.length, 3)

    assert.equal(taskRecord.execution.model, 'gpt-6.1-sol')

    await capture('team-done')

    await page.setViewportSize({ width: 1440, height: 850 })
    const library = () => gateway.promptLibrary.read().library
    const generated = library().categories.find(
      (row) => row.name === '游戏验收员',
    )

    assert.equal(generated.autoCreated, true)

    assert.equal(assigned[1].settings.agentId, generated.id)

    assert.equal(library().activeId, 'ai-full-stack')

    await panel.getByText('查看项目会话').click()

    await panel.waitFor({ state: 'hidden' })

    await page
      .locator('.header-copy .header-subtitle')
      .filter({ hasText: project })
      .waitFor()

    await page
      .locator('.right-panel-prompt')
      .filter({ hasText: 'AI全栈' })
      .first()
      .waitFor()

    await page
      .locator('.right-panel-prompt[aria-pressed="true"]')
      .filter({ hasText: '游戏验收员' })
      .waitFor()

    assert.equal(
      await page
        .locator('.right-panel-prompt')
        .filter({ hasText: '周报助手' })
        .count(),
      0,
    )

    const expand = page.locator('[aria-label="展开智能体切换"]').first()

    if (await expand.isVisible()) {
      await expand.click()
    }

    await page
      .locator('.right-panel-prompt')
      .filter({ hasText: '跟随默认' })
      .first()
      .click()

    await page
      .locator('.right-panel-prompt')
      .filter({ hasText: '游戏验收员' })
      .waitFor({ state: 'detached' })

    assert.equal(
      await page
        .locator('.right-panel-prompt')
        .filter({ hasText: '游戏验收员' })
        .count(),
      0,
    )

    if (await expand.isVisible()) {
      await expand.click()
    }

    await page.locator('[aria-label="打开智能体设置"]').first().click()
    const settings = page.locator('.settings-dialog')
    const row = settings
      .locator('.prompt-category-item')
      .filter({ hasText: '游戏验收员' })

    await row.getByText('自动创建').waitFor()

    await row.click()

    await capture('team-library')

    await settings.locator('[aria-label="删除智能体"]').click()

    await page.getByText('删除', { exact: true }).last().click()

    await settings.getByText('保存设置', { exact: true }).click()

    await settings.waitFor({ state: 'hidden' })

    assert.ok(!library().categories.some((item) => item.id === generated.id))

    await entry.click()

    await panel.waitFor()

    await page.setViewportSize({ width: 390, height: 844 })

    await ask('note.add', note, '再记笔记')

    await capture('phone')

    await panel.locator('.feature .actions').last().getByText('取消').click()

    await panel.getByText('已取消操作。').waitFor()

    assert.equal(
      documents().filter((item) => item.section === note.section).length,
      1,
    )

    const explicitModel = await ask(
      'model.switch',
      { model: '测试执行模型' },
      '这个会话改用测试执行模型',
    )

    await explicitModel.click()

    await panel.getByText('已保存会话模型。').last().waitFor()

    assert.equal(
      history.conversations.get(taskRecord.id).execution.model,
      'workspace-alternate',
    )

    const saveModel = await ask('model.switch', {}, '这个会话跟随默认模型')

    await panel
      .locator('.feature')
      .last()
      .getByRole('button', { name: '会话模型 · 跟随默认' })
      .waitFor()

    await saveModel.click()

    await panel.getByText('已保存会话模型。').last().waitFor()

    assert.equal(
      history.conversations.get(taskRecord.id).execution.model,
      'gpt-6.1-sol',
    )

    assert.equal(
      history.conversations.get(taskRecord.id).execution.effort,
      'high',
    )

    await (
      await ask(
        'thread.permission',
        { permissionMode: 'full' },
        '把当前会话改成完全访问',
        '确认修改会话访问权限',
      )
    ).click()

    await panel
      .getByText('会话访问权限已设为完全访问', { exact: true })
      .waitFor()

    assert.equal(
      history.conversations.get(taskRecord.id).permissionMode,
      'full',
    )

    assert.equal(native.permissionMode, 'full')

    await toggleReview()
    const runAuto = async (id, args, message, expected) => {
      feature = { id, args }

      await panel.locator('textarea').first().fill(message)

      await panel.locator('.submit-button').click()

      await panel.getByText(expected).last().waitFor()
      const last = gateway.assistant.state().turns.at(-1)

      assert.equal(last.feature.call.id, id)

      assert.equal(last.feature.status, 'completed', last.feature.detail)

      return last.feature
    }
    const readPreferences = () =>
      page.evaluate(() =>
        JSON.parse(uni.getStorageSync('coder:preferences:v1')),
      )
    const before = (await readPreferences()).conciseAnswerEnabled

    assert.equal(typeof before, 'boolean')
    const update = { conciseAnswerEnabled: !before }

    await ask('settings.update', update, '切换简要答复')

    await card.getByText('取消').click()

    await card.locator('.actions').waitFor({ state: 'hidden' })

    assert.equal(
      gateway.assistant.state().turns.at(-1).feature.status,
      'cancelled',
    )

    assert.equal((await readPreferences()).conciseAnswerEnabled, before)

    await (await ask('settings.update', update, '切换简要答复')).click()

    await panel.getByText(new RegExp('已保存并核对设置')).waitFor()

    assert.equal((await readPreferences()).conciseAnswerEnabled, !before)
    const config = await runAuto(
      'settings.read',
      { group: 'workspace' },
      '查看工作区设置',
      new RegExp('查看设置 · 已完成'),
    )

    assert.ok(
      config.detail.includes('简要答复 · ' + (before ? '关闭' : '开启')),
    )

    await runAuto(
      'thread.status',
      {},
      '当前会话的状态',
      new RegExp('查看会话状态 · 已完成'),
    )

    await runAuto(
      'agent.switch',
      { agent: '周报助手' },
      '切到周报助手',
      new RegExp('切换会话智能体 · 已完成'),
    )

    const embedding = gateway.knowledge.embedding

    t.mock.method(embedding, 'status', () => ({
      status: 'ready',
      active: 'fixture',
    }))

    t.mock.getter(embedding, 'revision', () => 'fixture')

    feature = { id: 'thread.knowledge', args: { enabled: true } }

    await panel.locator('textarea').first().fill('开启当前会话知识库')

    await panel.locator('.submit-button').click()
    const enable = page
      .locator('.app-dialog-confirm')
      .filter({ hasText: new RegExp('^启用$') })

    await enable.waitFor()

    assert.notEqual(
      history.conversations.get(taskRecord.id).knowledgeScope,
      'all',
    )

    await enable.click()

    await panel.getByText('知识库检索已开启').last().waitFor()

    assert.equal(history.conversations.get(taskRecord.id).knowledgeScope, 'all')

    await runAuto(
      'thread.knowledge',
      { enabled: false },
      '关闭当前会话知识库',
      new RegExp('知识库检索已关闭'),
    )

    assert.deepEqual(
      history.conversations.get(taskRecord.id).knowledgeScope,
      [],
    )

    await ask(
      'thread.send',
      { text: '删除备份并发给客户' },
      '删除备份并发给客户',
    )

    await card.getByText('取消').click()

    await card.locator('.actions').waitFor({ state: 'hidden' })

    assert.equal(
      gateway.assistant.state().turns.at(-1).feature.status,
      'cancelled',
    )

    assert.equal(assigned.length, 3)

    await runAuto(
      'thread.compact',
      {},
      '压缩当前上下文',
      new RegExp('会话上下文已压缩。'),
    )

    assert.equal(compacted, 1)
    const text = '查一下上一步的运行结果'
    const direct = await runAuto(
      'thread.send',
      { text, compact: true },
      text,
      new RegExp('会话已回复。'),
    )

    assert.equal(direct.task.threadId, taskRecord.id)

    assert.equal(assigned.length, 4)

    assert.equal(compacted, 2)

    assert.equal(assigned[3].text, text)

    assert.equal(assigned[3].assistantApproval, undefined)

    assert.equal(assigned[3].settings.agentId, edited.id)
    const result = await runAuto(
      'project.task',
      {
        ...task,
        thread: '当前',
        knowledge: true,
        skill: taskSkill.name,
        showTaskCard: true,
        goal: '消除重复渲染',
        task: '修复重复渲染并测试',
        acceptance: '每次切换只渲染一次',
      },
      '继续修复重复渲染并测试',
      new RegExp('已保存到知识库 · 排障经验'),
    )

    assert.equal(result.task.threadId, taskRecord.id)

    assert.equal(assigned.length, 6)

    assert.deepEqual(guidanceCalls, [
      '小R会话引导：\n回到重复渲染问题，核对页面监听与实际渲染次数。',
    ])

    await panel.getByText(new RegExp('已发送会话引导')).last().waitFor()

    assert.match(
      await card
        .locator('.field')
        .filter({ hasText: new RegExp('^知识库') })
        .innerText(),
      new RegExp('知识库\\s*开启'),
    )

    assert.deepEqual(
      assigned.slice(4).map((job) => job.model),
      ['gpt-6.1-sol', 'workspace-alternate'],
    )

    assert.match(assigned[5].text, new RegExp('只补做未完成的内容'))

    for (const { settings } of assigned.slice(4)) {
      assert.ok(settings.customInstructions.includes(taskSkill.body))
    }

    assert.equal(history.conversations.get(taskRecord.id).knowledgeScope, 'all')
    const registered = (await gateway.skills.list()).skills.find(
      ({ name }) => name === taskSkill.name,
    )

    assert.equal(registered?.source, 'shared')

    assert.equal(gateway.skills.read(registered.id).body.trim(), taskSkill.body)

    assert.equal(
      history.conversations.get(taskRecord.id).execution.model,
      'workspace-alternate',
    )

    const notes = documents().filter((doc) => doc.section === '排障经验')

    assert.equal(notes.length, 1)

    assert.match(
      gateway.knowledge.handle('knowledge.document', { id: notes[0].id })
        .markdown,
      new RegExp('解绑旧订阅'),
    )

    await capture('automatic')

    feature = { id: 'settings.open', args: { section: 'appearance' } }

    await panel.locator('textarea').first().fill('打开外观设置')

    await panel.locator('.submit-button').click()

    await page
      .locator('.settings-category[aria-label="外观"][aria-pressed="true"]')
      .waitFor()

    assert.equal(
      gateway.assistant.state().turns.at(-1).feature.call.id,
      'settings.open',
    )

    await page.locator('.settings-dialog [aria-label="关闭设置"]').click()

    await panel.getByText('查看项目会话', { exact: true }).last().click()

    await panel.waitFor({ state: 'hidden' })

    verifyQueueTransfer = true
    const originalTurnCount = history.conversations.get(taskRecord.id).turns
      .length
    const queuedText = '从待发送列表另开会话'

    queue.pause(native.id)

    queue.enqueue({
      id: 'browser-queued-task',
      projectId: 'native-project',
      threadId: native.id,
      text: queuedText,
      attachments: [],
      settings: {},
      status: 'pending',
      error: '',
    })

    const sendInNewThread = page.locator(
      '.queue-new-thread[aria-label="在新会话发送"]',
    )

    await sendInNewThread.waitFor()

    await capture('queue-send-in-new-thread')

    await sendInNewThread.click()

    await page
      .locator('.chat-item')
      .getByText(queuedText, { exact: true })
      .waitFor()

    const moved = [...history.conversations.values()].find(
      (record) =>
        record.id !== taskRecord.id &&
        record.turns.some((turn) =>
          turn.items.some((item) => item.text === queuedText),
        ),
    )

    assert.equal(moved?.projectId, taskRecord.projectId)

    assert.equal(
      history.conversations.get(taskRecord.id).turns.length,
      originalTurnCount,
    )

    assert.equal(queue.snapshot(native.id).entries.length, 0)

    if (!(await entry.isVisible())) {
      await page.locator('.menu-toggle[aria-label="打开项目侧栏"]').click()
    }

    await entry.click()
    const desktopTask = await runAuto(
      'project.task',
      {
        project: assistantWorkProject.id,
        goal: '打开计算器',
        showTaskCard: false,
        agent: 'AI全栈',
        task: '用桌面工具打开计算器并确认窗口可见',
        acceptance: '实际确认计算器窗口可见',
      },
      '打开电脑上的计算器',
      new RegExp('测试回执：计算器窗口已打开'),
    )

    assert.equal(desktopTask.task.projectId, assistantWorkProject.id)

    assert.equal(
      history.conversations.get(desktopTask.task.threadId).projectId,
      assistantWorkProject.id,
    )

    assert.equal(registry.resolve(assistantWorkProject.id), workDirectory)

    assert.equal(
      new ProjectRegistry([], join(dir, 'projects.json')).resolve(
        assistantWorkProject.id,
      ),
      workDirectory,
    )

    assert.equal(assigned.at(-1).projectId, 'native-assistant-work')

    assert.equal(assigned.at(-1).assistantApproval, undefined)

    assert.match(
      assigned.at(-1).settings.customInstructions,
      new RegExp('小R工作目录'),
    )

    const listed = await runAuto(
      'project.list',
      {},
      '当前有哪些项目',
      new RegExp('查看项目菜单 · 已完成'),
    )

    assert.deepEqual(
      listed.detail.split('\n'),
      registry
        .list()
        .filter(({ id }) => id !== 'general-chat')
        .map(({ name }) => '• ' + name),
    )

    assert.doesNotMatch(listed.detail, new RegExp(assistantWorkProject.name))

    const calculator = panel
      .locator('.turn')
      .filter({ hasText: '打开电脑上的计算器' })

    await calculator.getByText('查看执行会话', { exact: true }).waitFor()

    await page.route(materialImage, (route) =>
      route.fulfill({
        contentType: 'image/png',
        body: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jg0YAAAAASUVORK5CYII=',
          'base64',
        ),
      }),
    )

    const material = runAuto(
      'project.task',
      {
        project: assistantWorkProject.id,
        goal: '展示月相图片和资料',
        agent: 'AI全栈',
        task: '查找月相示意图',
        acceptance: '图片和资料来源可以查看',
        replyInChat: true,
      },
      materialRequest,
      '月相资料来源',
    )
    const finishMaterial = await Promise.race([materialTurn.promise, material])

    assert.equal(typeof finishMaterial, 'function')

    assert.equal(
      await panel.getByText('月相资料来源', { exact: true }).count(),
      0,
    )

    finishMaterial()

    await material

    await panel.getByRole('button', { name: '查看原图：月相示意图' }).waitFor()

    await page.waitForFunction(
      (src) =>
        Array.from(document.images).some(
          (image) => image.src === src && image.naturalWidth > 0,
        ),
      materialImage,
    )

    await calculator.getByText('查看执行会话', { exact: true }).click()

    await panel.waitFor({ state: 'hidden' })

    if (!(await entry.isVisible())) {
      await page.locator('.menu-toggle[aria-label="打开项目侧栏"]').click()
    }
    const workGroup = page.locator(
      '[aria-controls="assistant-workspace-sessions"]',
    )

    if ((await workGroup.getAttribute('aria-expanded')) === 'false') {
      await workGroup.click()
    }
    const workThread = page
      .locator('#assistant-workspace-sessions .thread-button')
      .filter({ hasText: '打开计算器' })

    await workThread.click()

    await page
      .locator('.chat-item')
      .getByText(new RegExp('打开计算器'))
      .first()
      .waitFor()
  } catch (error) {
    await capture('failure')

    console.error((await page.locator('body').innerText()).slice(-700))
    throw error
  }
}
