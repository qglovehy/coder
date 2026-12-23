import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { ProviderGateway } from '../../apps/pc-agent/src/websocket/ProviderGateway.ts'
import { ProjectRegistry } from '../../apps/pc-agent/src/project/ProjectRegistry.ts'
import { ApiConnections } from '../../apps/pc-agent/src/api/ApiConnections.ts'
import {
  KnowledgeModelOutputLimitError,
  KnowledgeModels,
} from '../../apps/pc-agent/src/services/KnowledgeModels.ts'
import { PromptLibrary } from '../../apps/pc-agent/src/services/PromptLibrary.ts'
import { PluginHarness } from '../../packages/plugin-harness/src/PluginHarness.ts'
const origin = process.env.TEST_H5_URL || 'http://127.0.0.1:19162'

test('小R同学 · 无项目助手工作区与电脑代理', async (t) => {
  const dir = process.env.CODER_CONFIG_DIR

  assert.ok(
    dir?.includes('coder-agent-test-config-'),
    '请先加载 apps/pc-agent/tests/setup.ts',
  )
  const token = 'assistant-fixture'
  const library = new PromptLibrary()

  library.save({
    revision: library.read().revision,
    library: {
      activeId: 'ai-full-stack',
      categories: [
        { id: 'ai-full-stack', name: 'AI全栈', instructions: '默认偏好测试' },
        { id: 'prompt-daily', name: '日常', instructions: '日常偏好测试' },
      ],
    },
  })
  const start = async (token) => {
    const api = new ApiConnections(process.env, token, 0)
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

    gateway.enableWorkspace(
      new ProjectRegistry([], join(dir, 'projects.json')),
      join(dir, 'workspace'),
      local,
    )

    gateway.listen((msg, client) => gateway.handle(msg, client, local))

    await gateway.ready()

    return gateway
  }
  const calls = []
  const knowledgeInputs = []
  const instructions = []
  let releaseToolCreation
  const creationGate = new Promise((resolve) => {
    releaseToolCreation = resolve
  })
  let releaseToolRun
  const runGate = new Promise((resolve) => {
    releaseToolRun = resolve
  })
  const request = PluginHarness.prototype.request
  const reuse = Promise.withResolvers()
  const formatting = Promise.withResolvers()
  const updateGate = Promise.withResolvers()
  const editNews = '这个工具 获取新闻 不带图 改一下'
  const editAgain = '修改每日新闻工具，增加更多来源'
  let newsId

  t.mock.method(
    PluginHarness.prototype,
    'request',
    async function (action, input) {
      if (
        action === 'assistant.runTool' &&
        input.arguments.text === '甲\n乙\n甲'
      ) {
        await reuse.promise
      }

      if (
        action === 'assistant.createTool' &&
        input.definition.name === '清理重复行'
      ) {
        await Promise.race([
          creationGate,
          delay(15000, undefined, { ref: false }),
        ])
      }

      if (
        action === 'assistant.runTool' &&
        input.arguments.text === '乙\n甲\n乙'
      ) {
        await Promise.race([runGate, delay(15000, undefined, { ref: false })])
      }

      return request.call(this, action, input)
    },
  )

  let fixtureModelAvailable = true
  let catalogReads = 0

  t.mock.method(
    KnowledgeModels.prototype,
    'executeAssistant',
    function (id, instruction, input, effort, signal, options) {
      return this.complete(
        id,
        instruction,
        input,
        effort,
        signal,
        undefined,
        undefined,
        options?.images,
      )
    },
  )

  t.mock.method(
    KnowledgeModels.prototype,
    'complete',
    async (id, _instructions, input) => {
      calls.push(id)

      knowledgeInputs.push(JSON.parse(input).knowledgeContext)

      instructions.push(_instructions)

      const {
        message,
        toolCatalog,
        name,
        requirements,
        toolResults,
        originalDefinition,
        recentTools,
      } = JSON.parse(input)

      if (message === editNews || message === editAgain) {
        if (!name) {
          const news = toolCatalog.tools.filter(
            (tool) => tool.name === '每日新闻',
          )

          assert.equal(news.length, 1)

          assert.equal(recentTools[0].pluginId, news[0].pluginId)

          if (message === editNews) {
            newsId = news[0].pluginId

            // 模拟旧模型仍然给配图版另起名字。
            return JSON.stringify({
              buildTools: [
                { name: '每日新闻（配图版）', requirements: '增加配图' },
              ],
            })
          }

          assert.equal(news[0].pluginId, newsId)

          assert.equal(news[0].version, '1.0.1')

          return JSON.stringify({
            updateTool: { pluginId: newsId, requirements: '增加更多来源' },
          })
        }

        assert.equal(name, '每日新闻')

        assert.equal(
          originalDefinition.recipe.source.url,
          'https://www.chinanews.com.cn/rss/scroll-news.xml',
        )

        if (message === editAgain) {
          return JSON.stringify({
            answer: '请提供新的订阅地址。' + '补充说明。'.repeat(40),
          })
        }

        await updateGate.promise

        return JSON.stringify({
          definition: {
            ...originalDefinition,
            description: '有配图时展示新闻图片和原文链接',
            recipe: {
              ...originalDefinition.recipe,
              code: String.raw`({source}) => {
              const image = source.match(new RegExp('<img src="(https:[^"]+)"'))?.[1]
              const links = source.match(new RegExp('https?:[^<\\s]+\\.shtml', 'g')) || []
              return (image ? '![新闻配图](' + image + ')\n' : '') + links.slice(0,3).join('\n')
            }`,
            },
          },
          sample: {
            source:
              '<img src="https://example.org/news.jpg"><link>https://example.org/news.shtml</link>',
            expected:
              '![新闻配图](https://example.org/news.jpg)\nhttps://example.org/news.shtml',
          },
        })
      }

      if (toolResults) {
        if (message === '再去重：甲\n乙\n甲') {
          await formatting.promise
        }

        assert.match(_instructions, new RegExp('coder-mixed-v1'))

        assert.equal(toolResults[0].text, '乙\n甲')

        return JSON.stringify({
          answer: [
            '```coder-mixed-v1',
            JSON.stringify({ type: 'list', items: ['乙', '甲'] }),
            '```',
          ].join('\n'),
        })
      }

      if (message === '再去重：甲\n乙\n甲') {
        const tool = toolCatalog.tools.find(({ name }) => name === '去重排序')

        return JSON.stringify({
          runTool: { pluginId: tool.pluginId, text: '甲\n乙\n甲' },
        })
      }

      if (name === '今日天气查询') {
        throw new KnowledgeModelOutputLimitError('模型达到输出长度上限')
      }

      if (message === '创建一个工具查询今日天气') {
        return JSON.stringify({
          buildTools: [{ name: '今日天气查询', requirements: '查询今日天气' }],
        })
      }
      const tools = {
        每日新闻: {
          recipe: {
            input: 'none',
            source: { url: 'https://www.chinanews.com.cn/rss/scroll-news.xml' },
            code: String.raw`({source}) => (source.match(new RegExp('https?:[^<\\s]+\\.shtml', 'g')) || []).slice(0, 3).join('\n')`,
          },
          sample: {
            source: '<link>https://www.chinanews.com.cn/test.shtml</link>',
            expected: 'https://www.chinanews.com.cn/test.shtml',
          },
        },
        清理重复行: {
          recipe: {
            input: 'text',
            code: '({text}) => [...new Set(text.split("\\n").map(line => line.trim()))].join("\\n")',
          },
          sample: { text: ' x\nx ', expected: 'x' },
        },
        按行排序: {
          recipe: {
            input: 'text',
            code: '({text}) => ({text: text.split("\\n").sort().join("\\n"), coderBlocks: [{type:"list",items:text.split("\\n").sort()}]})',
          },
          sample: { text: 'b\na', expected: 'a\nb' },
        },
        去重排序: {
          recipe: {
            input: 'text',
            code: '({text}) => [...new Set(text.split("\\n"))].sort().join("\\n")',
          },
          sample: { text: 'b\na\nb', expected: 'a\nb' },
        },
      }

      if (name && requirements && tools[name]) {
        const { recipe, sample } = tools[name]

        assert.match(_instructions, new RegExp('生成 CodeR 插件'))

        return JSON.stringify({
          definition: {
            name,
            description: requirements,
            recipe: { type: 'code', ...recipe },
          },
          sample,
        })
      }

      if (message === '创建一个工具用于获取每日新闻') {
        return JSON.stringify({
          buildTools: [
            {
              name: '每日新闻',
              requirements: '从公开订阅获取最新新闻标题、发布时间和原文链接',
            },
          ],
        })
      }

      if (message === '创建清理重复行、按行排序两个工具，排序：南\n北') {
        return JSON.stringify({
          buildTools: [
            { name: '清理重复行', requirements: '清除空白并逐行去重' },
            {
              name: '按行排序',
              requirements: '对输入文本逐行排序',
              run: { text: '南\n北' },
            },
          ],
        })
      }

      if (message === '用之前的工具获取最新新闻') {
        const tool = toolCatalog.tools.find(({ name }) => name === '每日新闻')

        assert.equal(tool.status, 'ready')

        return JSON.stringify({ runTool: { pluginId: tool.pluginId } })
      }

      if (
        message ===
        '以后名单都按这个顺序处理，先去重再排序，这次先处理：乙\n甲\n乙'
      ) {
        assert.match(_instructions, new RegExp('可以重复执行的固定流程'))

        return JSON.stringify({
          buildTools: [
            {
              name: '去重排序',
              requirements: '去除重复行并排序',
              run: { text: '乙\n甲\n乙' },
            },
          ],
        })
      }

      if (JSON.parse(input).message === '合并去重并排序：b,a,b 和 c,a') {
        return JSON.stringify({
          steps: [
            { id: 'a', op: 'split', from: [], text: 'b,a,b', arg: ',' },
            { id: 'b', op: 'split', from: [], text: 'c,a', arg: ',' },
            { id: 'u', op: 'unique', from: ['a', 'b'] },
            { id: 's', op: 'sort', from: ['u'] },
          ],
        })
      }

      if (JSON.parse(input).message === '展示混排示例') {
        const blocks = [
          ..._instructions.matchAll(
            new RegExp('^示例 JSON：(\\{[^\\n]+\\})$', 'gm'),
          ),
        ]
          .map(([, json]) => JSON.parse(json))
          .filter(({ type }) => !['image', 'carousel', 'imageGrid'].includes(type))

        return JSON.stringify({
          answer: [
            '示例 [1]',
            ...blocks.map((block) =>
              ['```coder-mixed-v1', JSON.stringify(block), '```'].join('\n'),
            ),
          ].join('\n\n'),
        })
      }

      if (JSON.parse(input).message === '展示清单') {
        assert.match(_instructions, new RegExp('coder-mixed-v1'))

        return JSON.stringify({
          answer: [
            '**今日安排**',
            '',
            '```coder-mixed-v1',
            JSON.stringify({
              type: 'checklist',
              items: [
                { text: '确认行程', checked: true },
                { text: '预订酒店', checked: false },
              ],
            }),
            '```',
          ].join('\n'),
        })
      }

      if (JSON.parse(input).message === '一小时后提醒') {
        return JSON.stringify({
          reminder: {
            text: '检查行程',
            time: new Date(Date.now() + 3600000).toISOString(),
          },
        })
      }

      return JSON.stringify({ answer: '测试回复已收到' })
    },
  )
  const local = async ({ action }) => {
    if (action === 'device.status') {
      return { online: true, capabilities: [] }
    }

    if (action === 'model.list') {
      catalogReads++
      const ids = fixtureModelAvailable
        ? ['gpt-6.1-sol', 'fixture-b']
        : ['gpt-6.1-sol']

      return ids.map((id) => ({
        id,
        name: id,
        efforts: ['high'],
        defaultEffort: 'high',
        isDefault: id !== 'fixture-b',
      }))
    }

    if (action === 'thread.list' || action === 'thread.archiveList') {
      return { threads: [], nextCursor: null }
    }

    if (action === 'usage.read') {
      return { buckets: [], fetchedAt: Date.now() }
    }

    return []
  }

  let gateway = await start(token)

  t.after(() => gateway.close())
  const browser = await chromium.launch({
    executablePath: process.env.TEST_CHROME,
  })

  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 1530, height: 797 },
    colorScheme: 'dark',
  })

  page.on('pageerror', (e) => console.error(e.message.slice(0, 300)))

  page.setDefaultTimeout(14000)
  const folder = resolve('.cache/assistant-ui')

  await mkdir(folder, { recursive: true })
  /** 保存工作区验收截图。
   * @param name 场景名称。
   */
  async function capture(name) {
    await page.screenshot({ path: join(folder, name + '.png') })
  }

  /** 等待模型菜单显示完成，避免截到透明的第一帧。
   * @param name 截图文件名。
   */
  async function capturePicker(name) {
    await page
      .locator('.model-settings-panel.shown')
      .evaluate((panel) =>
        Promise.all(
          panel.getAnimations().map((animation) => animation.finished),
        ),
      )

    await capture(name)
  }

  /** 从会话验证工具创建、进度、工具面板和跨会话复用。 */
  async function checkToolCreation() {
    const input = page.locator('.assistant textarea').first()
    const submit = page.locator('.assistant .submit-button')
    const turn = page.locator('.assistant .turn').last()
    const progress = turn.locator('.tool-creation')
    const panel = page.locator('.plugin-panel')
    const closeTools = async () => {
      await page.keyboard.press('Escape')

      await panel.waitFor({ state: 'hidden' })
    }

    await input.fill('创建一个工具用于获取每日新闻')

    await submit.click()

    await progress.getByText('创建完成', { exact: true }).waitFor()

    await capture('created-tool')

    await progress.getByText('打开工具', { exact: true }).click()

    await panel.getByText('运行', { exact: true }).waitFor()

    await capture('created-tool-panel')

    if (process.env.TEST_ASSISTANT_LIVE_FEED === '1') {
      await panel.getByText('运行', { exact: true }).click()

      await panel
        .getByText(
          new RegExp('https:\\/\\/www\\.chinanews\\.com\\.cn\\/.+\\.shtml'),
        )
        .first()
        .waitFor()

      await capture('created-tool-live')

      await closeTools()

      await page.locator('.assistant-entry').click()

      await page.locator('.assistant .hello').waitFor()

      await input.fill('用之前的工具获取最新新闻')

      await submit.click()

      await turn
        .getByText(
          new RegExp('https:\\/\\/www\\.chinanews\\.com\\.cn\\/.+\\.shtml'),
        )
        .first()
        .waitFor()

      await capture('created-tool-reused')
    } else {
      await closeTools()
    }

    await input.fill(editNews)

    await submit.click()

    await progress.getByText('正在修改工具', { exact: true }).waitFor()

    await capture('updating-tool')

    updateGate.resolve()

    await progress.getByText('修改完成', { exact: true }).waitFor()

    await progress.getByText('v1.0.1').waitFor()

    assert.doesNotMatch(await progress.innerText(), new RegExp('创建|配图版'))

    await progress.getByText('打开工具', { exact: true }).click()

    await panel.getByText('运行', { exact: true }).waitFor()

    await closeTools()

    await input.fill(editAgain)

    await submit.click()

    await progress.getByText('修改失败', { exact: true }).waitFor()

    assert.match(await progress.innerText(), new RegExp('请提供新的订阅地址'))

    assert.doesNotMatch(
      await progress.innerText(),
      new RegExp('创建|文本格式或长度不正确'),
    )

    await capture('updated-tool')

    await input.fill('创建清理重复行、按行排序两个工具，排序：南\n北')

    await submit.click()

    await progress.getByText('正在创建工具', { exact: true }).waitFor()

    await progress.getByText('等待创建', { exact: true }).waitFor()

    await capture('creating-tools')

    releaseToolCreation()

    await progress.getByText('2/2 可用', { exact: true }).waitFor()

    assert.equal(
      await progress.getByText('打开工具', { exact: true }).count(),
      2,
    )

    await progress
      .locator('.mixed-answer')
      .getByText('北', { exact: true })
      .waitFor()

    await turn.getByText('查看原文').click()

    assert.equal(
      await progress.locator('.tool-execution-output').innerText(),
      '北\n南',
    )

    await turn.getByText('查看混排').click()

    await capture('created-tools')

    await page.setViewportSize({ width: 390, height: 844 })

    await progress.getByText('2/2 可用', { exact: true }).waitFor()

    await capture('created-tools-phone')

    await input.fill(
      '以后名单都按这个顺序处理，先去重再排序，这次先处理：乙\n甲\n乙',
    )

    await submit.click()

    await progress.getByText('创建完成', { exact: true }).waitFor()

    await progress.getByText('正在运行', { exact: true }).waitFor()

    await capture('running-created-tool')

    releaseToolRun()

    const runReply = progress.filter({ hasText: '去重排序' }).locator('..')

    await runReply
      .locator('.mixed-answer')
      .getByText('乙', { exact: true })
      .waitFor()

    await runReply.getByText('查看原文').click()

    await progress.getByText('运行结果', { exact: true }).waitFor()

    assert.equal(
      await progress.locator('.tool-execution-output').innerText(),
      '乙\n甲',
    )

    await runReply.getByText('查看混排').click()

    await capture('ran-created-tool')

    await input.fill('再去重：甲\n乙\n甲')

    await submit.click()
    const status = turn.locator('.tool-call')

    await status.getByText('正在调用').waitFor()

    await status.getByText('去重排序').waitFor()

    assert.equal(await turn.getByText('正在思考').count(), 0)
    const elapsed = turn.locator('.byline .turn-duration')
    const first = await elapsed.innerText()

    assert.match(first, new RegExp('^已处理 \\d+秒$'))

    await page.waitForFunction(
      (label) =>
        [...document.querySelectorAll('.assistant .byline .turn-duration')].at(
          -1,
        )?.innerText !== label,
      first,
    )

    assert.notEqual(await elapsed.innerText(), first)

    await capture('tool-running')

    reuse.resolve()

    await status.getByText('正在整理结果').waitFor()

    formatting.resolve()

    await status.getByText('已调用').waitFor()
    const finalDuration = await elapsed.innerText()

    await page.waitForTimeout(1100)

    assert.equal(await elapsed.innerText(), finalDuration)

    await turn.locator('.mixed-answer').waitFor()

    await capture('tool-completed')

    await page.setViewportSize({ width: 1530, height: 797 })

    await page.locator('.assistant .tools-trigger').click()

    await panel.getByText('去重排序', { exact: true }).first().waitFor()

    await closeTools()

    await page.locator('.new-chat:not(.new-session):visible').click()

    await page.locator('.plugins-trigger:visible').click()

    await panel.getByText('去重排序', { exact: true }).first().waitFor()

    const spacing = await panel
      .locator('.plugin-context-note')
      .evaluate((note) => {
        const list = note.parentElement.querySelector('.plugin-list')

        return (
          list.getBoundingClientRect().top - note.getBoundingClientRect().bottom
        )
      })

    assert.ok(spacing >= 12, '项目提示与工具列表之间应留出至少 12px')

    await capture('created-tool-in-new-chat')

    await panel
      .locator('.plugin-choice')
      .filter({ hasText: '去重排序' })
      .click()

    await panel.locator('textarea').fill('丙\n丁\n丙')

    await panel.getByText('运行', { exact: true }).click()

    await panel.getByText(new RegExp('丁\\s*丙')).waitFor()

    await closeTools()
  }

  /** 仅替换向量和回答模型，实际走本机资料导入、索引、检索和引用。 */
  async function checkKnowledge() {
    const library = gateway.knowledge
    const embedding = library.embedding

    t.mock.getter(embedding, 'revision', () => 'fixture-e5')

    t.mock.method(embedding, 'status', () => ({
      status: 'ready',
      active: 'fixture-e5',
    }))

    t.mock.method(embedding, 'embed', async (values) =>
      values.map((value) =>
        value.includes('向量索引')
          ? Float32Array.of(1, 0)
          : Float32Array.of(0, 1),
      ),
    )

    library.handle('knowledge.import', {
      title: '向量索引',
      type: 'document',
      date: '2026-12-01',
      text: '校验分片，重建本地索引。',
      daily: false,
    })
    const deadline = Date.now() + 15000

    while (library.busy && Date.now() < deadline) {
      await delay(20)
    }

    assert.equal(library.busy, false)
    const trigger = page.locator('.assistant .knowledge-scope-trigger')
    const enabled = page.locator('.assistant .knowledge-scope-enabled')
    const send = async (question) => {
      await page.locator('.assistant textarea').first().fill(question)

      await page.locator('.assistant .submit-button').click()

      await page
        .locator('.assistant .turn')
        .filter({ hasText: question })
        .getByText('测试回复已收到')
        .waitFor()
    }

    await page.locator('.assistant [aria-label="新对话"]').click()

    await trigger.click()

    await page.locator('.app-dialog-confirm').getByText('启用').click()

    await enabled.waitFor()

    await send('介绍向量索引')

    assert.match(knowledgeInputs.at(-1), new RegExp('校验分片'))

    await send('那失败后怎么恢复？')

    assert.match(knowledgeInputs.at(-1), new RegExp('校验分片'))

    await capture('knowledge')

    await page.locator('.assistant .knowledge-citation-title').last().click()

    await page
      .locator('.knowledge-citation-dialog')
      .getByText(new RegExp('校验分片'))
      .first()
      .waitFor()

    await page.keyboard.press('Escape')

    await page.locator('.assistant [aria-label="新对话"]').click()

    await enabled.waitFor({ state: 'hidden' })

    await page
      .locator('.assistant-sessions .thread-button')
      .filter({ hasText: '介绍向量索引' })
      .click()

    await enabled.waitFor()

    await trigger.click()

    await enabled.waitFor({ state: 'hidden' })

    await send('再次介绍向量索引')

    assert.equal(knowledgeInputs.at(-1), undefined)

    assert.equal(
      await page.locator('.assistant .knowledge-citation-title').count(),
      0,
    )

    await trigger.click()

    await enabled.waitFor()

    await page.locator('.assistant .knowledge-citation-title').last().waitFor()

    await page.setViewportSize({ width: 390, height: 844 })

    await page.waitForTimeout(400)

    await capture('knowledge-mobile')

    await trigger.click()

    await enabled.waitFor({ state: 'hidden' })

    await page.setViewportSize({ width: 1530, height: 797 })
  }

  /** 从超限卡片打开设置，验证拖选消息和名称保存。 */
  async function checkAssistantName() {
    const request = '创建一个工具查询今日天气'

    await page.locator('.assistant textarea').first().fill(request)

    await page.locator('.assistant .submit-button').click()
    const failed = page.locator('.turn').last()

    await failed.getByText('创建失败', { exact: true }).waitFor()
    const bubble = failed.locator('.mine')
    const bounds = await bubble.evaluate((element) => {
      const range = document.createRange()

      range.selectNodeContents(element)

      return range.getBoundingClientRect().toJSON()
    })

    await page.mouse.move(bounds.x + 1, bounds.y + bounds.height / 2)

    await page.mouse.down()

    await page.mouse.move(bounds.right - 1, bounds.y + bounds.height / 2, {
      steps: 10,
    })

    await page.mouse.up()

    assert.equal(
      await page.evaluate(() => window.getSelection()?.toString()),
      request,
    )

    await capture('assistant-output-limit')

    await failed.getByText('更换模型', { exact: true }).click()

    await page
      .locator('.settings-category[aria-label="小R同学"][aria-pressed="true"]')
      .waitFor()
    const settingsPicker = page.locator(
      '.assistant-settings .model-settings-trigger',
    )

    await settingsPicker.click()

    const settingsMenu = page.locator('.model-settings-modal')
    const codex = settingsMenu
      .locator('.model-option')
      .filter({ hasText: 'gpt-6.1-sol' })

    assert.equal(await codex.locator('.model-source').innerText(), 'Codex')

    await capturePicker('settings-picker')

    await settingsMenu.locator('[aria-label="关闭模型选择"]').click()

    await settingsMenu.waitFor({ state: 'hidden' })

    const input = page.getByRole('textbox', { name: '显示名称' })

    await input.fill('星星助手')

    await page.locator('.save-assistant-model').click()

    await page
      .locator('.assistant-settings')
      .getByText('已保存', { exact: true })
      .waitFor()

    await page
      .getByRole('switch', { name: '在侧栏显示星星助手工作目录' })
      .waitFor()

    assert.equal(gateway.assistant.state().displayName, '星星助手')

    await capture('assistant-display-name-settings')

    await page.keyboard.press('Escape')

    await page
      .locator('.assistant-entry')
      .getByText('星星助手', { exact: true })
      .waitFor()
    const workspaceEntry = page.locator(
      '[aria-controls="assistant-workspace-sessions"]',
    )

    await workspaceEntry
      .getByText('星星助手工作目录', { exact: true })
      .waitFor()

    await page
      .locator('.header-title')
      .getByText('星星助手', { exact: true })
      .waitFor()

    await page.getByPlaceholder('和星星助手聊聊，或交代一件事…').waitFor()

    await capture('assistant-display-name')

    await page.locator('.settings-trigger:visible').click()

    await page.locator('.settings-category[aria-label="星星助手"]').click()

    assert.equal(await input.inputValue(), '星星助手')

    await input.fill('')

    await page.locator('.save-assistant-model').click()

    await page.locator('.settings-category[aria-label="小R同学"]').waitFor()

    await page
      .getByRole('switch', { name: '在侧栏显示小R同学工作目录' })
      .waitFor()

    assert.equal(gateway.assistant.state().displayName, undefined)

    await page.keyboard.press('Escape')

    await workspaceEntry.getByText('小R同学工作目录', { exact: true }).waitFor()
  }
  const url = new URL(origin)

  url.hash =
    '/pages/workspace/index?' +
    new URLSearchParams({
      localSetup: JSON.stringify({ port: gateway.port, token }),
    })

  try {
    await page.goto(url.href, { timeout: 60000 })

    await page
      .getByRole('button', { name: '返回基础模式', exact: true })
      .click()
    const entry = page.locator('.assistant-entry')

    await entry.waitFor({ timeout: 60000 })

    // 部分 App 缺少 Intl 或 Array.at，折叠屏双栏也要能直接打开助手。
    await page.setViewportSize({ width: 714, height: 725 })

    await page.evaluate(() => {
      Reflect.deleteProperty(globalThis, 'Intl')

      Reflect.deleteProperty(Array.prototype, 'at')
    })

    await entry.click()

    await page.locator('.assistant .hello').waitFor()

    await page.locator('.assistant textarea').first().waitFor()

    await capture('home-fold-no-intl')

    const choices = page.locator('.assistant .choices uni-button')
    const draft = page.locator('.assistant textarea').first()

    assert.equal(await choices.count(), 6)

    const first = await choices.first().boundingBox()
    const second = await choices.nth(1).boundingBox()
    const last = await choices.last().boundingBox()

    assert.equal(first.y, second.y)

    assert.ok(last.y + last.height < (await draft.boundingBox()).y)

    for (const [label, text] of [
      ['在 D 盘新建电商项目', '帮我在 D 盘创建一个电商项目。'],
      ['打开接口设计会话', '进入零代码平台的接口设计会话。'],
      ['导出完整知识库备份', '帮我导出知识库。'],
      ['从备份恢复知识库', '帮我导入知识库备份。'],
      ['查找创业相关笔记', '帮我在知识库里查找创业相关的笔记。'],
      ['写一条创业思考笔记', '记一条笔记，分类叫创业思考，内容是……'],
    ]) {
      await choices.filter({ hasText: label }).click()

      assert.equal(await draft.inputValue(), text)

      assert.ok(await draft.evaluate((el) => document.activeElement === el))

      assert.equal(
        await page.locator('.assistant .turn, .assistant .sheet').count(),
        0,
      )
    }

    await page.keyboard.type('Idea')

    assert.match(await draft.inputValue(), new RegExp('内容是……Idea$'))

    assert.deepEqual(calls, [])

    await draft.fill('')

    await page.setViewportSize({ width: 320, height: 640 })

    assert.ok(
      await choices.evaluateAll((buttons) =>
        buttons.every(
          (button) =>
            button.clientHeight <= 42 &&
            button.scrollWidth <= button.clientWidth,
        ),
      ),
    )

    await capture('examples-small')

    await page.setViewportSize({ width: 390, height: 844 })

    await choices.filter({ hasText: '查找创业相关笔记' }).click()

    await page.getByText('查找笔记前，请先在输入框下方启用知识库').waitFor()

    await capture('examples-phone')

    await draft.fill('')

    await page.setViewportSize({ width: 1530, height: 797 })

    await page.reload()

    await entry.waitFor()

    await capture('entry')

    await entry.click()

    await page.locator('.hello').waitFor()

    if (process.env.TEST_ASSISTANT_KNOWLEDGE_ONLY === '1') {
      await checkKnowledge()

      return
    }

    if (process.env.TEST_ASSISTANT_TOOL_CREATION_ONLY === '1') {
      await checkAssistantName()

      await checkToolCreation()

      return
    }

    await page.waitForTimeout(550)

    await capture('home')
    const tools = page.locator('.assistant .tools-trigger')

    await tools.hover()

    assert.equal(
      await tools.evaluate(
        (button) => getComputedStyle(button).backgroundColor,
      ),
      'rgba(0, 0, 0, 0)',
    )

    const actionsRow = await page
      .locator('.new-conversation-actions')
      .boundingBox()
    const shortcut = await entry.boundingBox()

    assert.equal(shortcut.x, actionsRow.x)

    assert.equal(shortcut.width, actionsRow.width)

    const rail = page.getByRole('complementary', { name: '小R同学右栏' })
    const agentCard = rail.locator('.right-panel-prompts-section')
    const agentToggle = agentCard.locator('.right-panel-section-toggle')

    /** 检查右栏不会挤偏欢迎区或输入框。 */
    async function checkCenter() {
      const main = await page.locator('.workspace-main').boundingBox()
      const middle = main.x + main.width / 2

      for (const selector of ['.hero', '.composer']) {
        const rect = await page.locator('.assistant ' + selector).boundingBox()

        assert.ok(Math.abs(rect.x + rect.width / 2 - middle) < 1, selector)
      }
    }

    await checkCenter()

    assert.equal(
      await rail.getByText(new RegExp('正在跟进|最近提醒')).count(),
      0,
    )

    assert.equal(
      await page.locator('.assistant .attachment-trigger').count(),
      0,
    )

    await page.setViewportSize({ width: 1150, height: 797 })

    await rail.locator('[aria-label="展开智能体切换"]').waitFor()

    await checkCenter()

    await capture('rail-folded')

    await agentToggle.click()

    assert.equal(await agentToggle.getAttribute('aria-expanded'), 'true')

    await page.locator('.hello').click()

    assert.equal(await agentToggle.getAttribute('aria-expanded'), 'false')

    await page.setViewportSize({ width: 1530, height: 797 })

    await agentCard.locator('[aria-label="打开智能体设置"]').waitFor()

    const input = page.locator('.assistant textarea').first()

    assert.match(await input.getAttribute('placeholder'), new RegExp('小R同学'))

    await input.fill('保留我的草稿')

    await page.locator('.new-chat').first().click()

    await entry.click()

    assert.equal(await input.inputValue(), '保留我的草稿')

    await input.fill('你好')

    await page.locator('.assistant .submit-button').click()

    await page.getByText('测试回复已收到').waitFor()

    assert.deepEqual(calls, ['cli:codex:gpt-6.1-sol'])

    assert.match(instructions[0], new RegExp('默认偏好测试'))

    await page.locator('.assistant .model-settings-trigger').click()

    await page
      .locator('.model-settings-panel .model-note[role=status]')
      .waitFor({ state: 'hidden' })
    const readsBeforeSwitch = catalogReads
    const selections = await page
      .locator('.model-settings-panel')
      .evaluate(async (panel) => {
        const options = [
          ...panel.querySelectorAll('.model-option:not(.default-option)'),
        ]
        const selected = []

        for (const name of ['fixture-b', 'gpt-6.1-sol', 'fixture-b']) {
          options.find((button) => button.textContent.includes(name)).click()

          await Promise.resolve()

          selected.push(
            options
              .find((button) => button.getAttribute('aria-pressed') === 'true')
              ?.querySelector('.model-option-name')
              ?.textContent.trim(),
          )
        }

        return selected
      })

    assert.deepEqual(selections, ['fixture-b', 'gpt-6.1-sol', 'fixture-b'])

    const daily = page.locator('.prompt-choice').filter({ hasText: '日常' })

    await daily.click()

    await page
      .locator('.rail .right-panel-prompt[aria-pressed=true]')
      .filter({ hasText: '日常' })
      .waitFor()

    assert.equal(catalogReads, readsBeforeSwitch)

    await page.locator('.assistant .model-settings-trigger').click()

    await daily.waitFor()

    assert.equal(await page.locator('.assistant .composer-footnote').count(), 1)

    assert.equal(
      await page.locator('.assistant .model-settings-heading').count(),
      1,
    )

    assert.equal(await page.locator('.model-settings-modal').count(), 0)
    const bar = await page.locator('.assistant .composer').boundingBox()
    const message = await page.locator('.assistant .turn').first().boundingBox()

    assert.ok(
      Math.abs(bar.width - message.width) < 1 &&
        Math.abs(bar.x - message.x) < 1,
      JSON.stringify({ bar, message }),
    )

    await capturePicker('picker')

    assert.equal(
      await page.locator('.default-copy .model-note').innerText(),
      'gpt-6.1-sol · 高',
    )

    await page.setViewportSize({ width: 390, height: 844 })
    const selectedOption = page.locator('.model-option[aria-pressed="true"]')

    assert.equal(
      await selectedOption.locator('.model-source').innerText(),
      'Codex',
    )

    await page.waitForFunction(() => {
      const panel = document.querySelector('.model-settings-panel')
      const bounds = panel.getBoundingClientRect()
      const name = panel.querySelector(
        '.model-option[aria-pressed="true"] .model-option-name',
      )
      const source = panel.querySelector(
        '.model-option[aria-pressed="true"] .model-source',
      )

      return (
        bounds.left >= 0 &&
        bounds.right <= window.innerWidth &&
        name.getBoundingClientRect().right <=
          source.getBoundingClientRect().left
      )
    })

    await capturePicker('picker-phone')

    await page.setViewportSize({ width: 1530, height: 797 })

    await page
      .locator('.model-settings-dismiss')
      .click({ position: { x: 5, y: 5 } })

    await page
      .locator('.rail .right-panel-prompt[aria-pressed=true]')
      .filter({ hasText: '日常' })
      .waitFor()

    await page.reload()

    await entry.click()

    await page
      .locator('.assistant .model-settings-trigger')
      .filter({ hasText: 'fixture-b' })
      .waitFor()

    await page.goto('about:blank')

    await gateway.close()
    const rotated = 'fixture-restart'

    gateway = await start(rotated)

    url.hash =
      '/pages/workspace/index?' +
      new URLSearchParams({
        localSetup: JSON.stringify({ port: gateway.port, token: rotated }),
      })

    await page.goto(url.href)

    const chatToggle = page.locator(
      '[data-project-id="general-chat"] .project-toggle',
    )

    assert.equal(await chatToggle.getAttribute('aria-expanded'), 'false')

    await chatToggle.click()

    assert.equal(await chatToggle.getAttribute('aria-expanded'), 'true')

    await chatToggle.click()

    assert.equal(await chatToggle.getAttribute('aria-expanded'), 'false')

    await entry.click()

    await page
      .locator('.assistant .model-settings-trigger')
      .filter({ hasText: 'fixture-b' })
      .waitFor()

    const picker = page.locator('.assistant .model-settings-trigger')

    await picker.filter({ hasText: 'fixture-b' }).waitFor()

    await picker.click()

    assert.equal(await daily.getAttribute('aria-pressed'), 'true')

    assert.equal(
      await page
        .locator('.model-option')
        .filter({ hasText: 'fixture-b' })
        .getAttribute('aria-pressed'),
      'true',
    )

    await page
      .locator('.model-settings-dismiss')
      .click({ position: { x: 5, y: 5 } })

    await input.fill('重启后继续')

    await page.locator('.assistant .submit-button').click()

    await page.getByText('测试回复已收到').waitFor()

    assert.deepEqual(calls, ['cli:codex:gpt-6.1-sol', 'cli:codex:fixture-b'])

    assert.match(instructions[1], new RegExp('日常偏好测试'))

    assert.doesNotMatch(instructions[1], new RegExp('默认偏好测试'))

    const sessions = page.locator('.assistant-sessions')
    const rows = sessions.locator('.thread-button')
    const historyToggle = sessions.locator('.assistant-history-toggle')

    assert.equal(await historyToggle.getAttribute('aria-expanded'), 'false')

    await historyToggle.click()

    await rows.nth(1).waitFor()

    assert.deepEqual(await rows.allTextContents(), ['重启后继续', '你好'])

    await input.fill('第二条草稿')

    await page.locator('.new-chat').first().click()

    await sessions.locator('.project-toggle').click()

    await sessions.locator('.thread-collapse.collapsed').waitFor()

    await sessions.locator('.project-toggle').click()

    await rows.last().click()

    await page
      .locator('.assistant .mine')
      .getByText('你好', { exact: true })
      .waitFor()

    assert.equal(await input.inputValue(), '')

    await input.fill('第一条草稿')

    await rows.first().click()

    assert.equal(await input.inputValue(), '第二条草稿')

    await rows.last().click()

    assert.equal(await input.inputValue(), '第一条草稿')

    await rows.first().click()

    await input.fill('')

    await page.locator('.assistant .mine').getByText('重启后继续').waitFor()

    await capture('sessions')

    await entry.click()

    await page.locator('.assistant .hello').waitFor()

    assert.equal(await sessions.locator('[aria-current="page"]').count(), 0)

    await rows.first().click()

    await page.locator('.assistant .mine').getByText('重启后继续').waitFor()

    const agents = agentCard.locator('.right-panel-prompt')

    fixtureModelAvailable = false

    await agents.first().click()

    await agents.first().and(page.locator('[aria-pressed=true]')).waitFor()

    await agents.filter({ hasText: '日常' }).click()

    await agents
      .filter({ hasText: '日常' })
      .and(page.locator('[aria-pressed=true]'))
      .waitFor()

    fixtureModelAvailable = true

    await capture('agents')

    await agentCard.locator('[aria-label="打开智能体设置"]').click()

    await page.locator('.settings-dialog .settings-prompts').waitFor()

    await page.locator('.settings-dialog [aria-label="关闭设置"]').click()

    await page.setViewportSize({ width: 390, height: 844 })

    await rail.waitFor({ state: 'hidden' })

    await page.waitForTimeout(550)

    await capture('phone')

    await input.fill('展示清单')

    await page.locator('.assistant .submit-button').click()
    const mixed = page.locator('.assistant .turn').last()

    await mixed.locator('.mixed-answer').getByText('预订酒店').waitFor()

    assert.equal(calls.at(-1), 'cli:codex:fixture-b')

    assert.match(instructions.at(-1), new RegExp('日常偏好测试'))

    const actions = mixed.locator('.mixed-message-actions')

    await actions.locator('[aria-label="复制文字"]').waitFor()
    const toggle = await actions.locator('.toggle-presentation').boundingBox()

    assert.ok(Math.abs(toggle.x - (await actions.boundingBox()).x) < 1)

    await mixed.locator('.toggle-presentation').click()

    await mixed.locator('.mixed-answer').waitFor({ state: 'hidden' })

    assert.doesNotMatch(await mixed.innerText(), new RegExp('coder-mixed-v1'))

    await mixed.locator('.toggle-presentation').click()

    await mixed.locator('.mixed-answer').waitFor()

    await input.fill('一小时后提醒')

    await page.locator('.assistant .submit-button').click()

    await page
      .locator('.assistant .mixed-reminder')
      .getByText('检查行程')
      .waitFor()

    await page.waitForTimeout(350)

    await capture('mixed')

    assert.equal(
      await page
        .getByRole('button', { name: new RegExp('核对并设置提醒') })
        .count(),
      0,
    )

    await input.fill('合并去重并排序：b,a,b 和 c,a')

    await page.locator('.assistant .submit-button').click()

    await page.locator('.assistant .mixed-tool-steps').waitFor()

    await page.locator('.assistant .mixed-tool-step .verified').nth(3).waitFor()
    const output = page.locator('.assistant .turn').last().locator('.literal')

    assert.equal(await output.innerText(), 'a\nb\nc')

    assert.equal(
      await page
        .locator('.assistant .mixed-tool-step')
        .filter({ hasText: '已核对' })
        .count(),
      4,
    )

    await page.waitForTimeout(300)

    await capture('workflow')

    await input.fill('展示混排示例')

    await page.locator('.assistant .submit-button').click()

    const mixedExamples = page.locator('.assistant .turn').last()

    await mixedExamples.locator('.answer-resources').waitFor()

    await mixedExamples.locator('.mixed-table').first().waitFor()

    await mixedExamples.locator('.answer-tab').first().press('End')

    await mixedExamples
      .locator('.answer-tab-panel')
      .getByText('首次发布')
      .waitFor()

    const accordion = mixedExamples.locator('.mixed-accordion')
    const accordionHeading = accordion.locator('.panel-heading').first()

    await accordionHeading.scrollIntoViewIfNeeded()

    await page.waitForFunction(() => {
      const heading = document.querySelector('.mixed-accordion .panel-heading')
      const arrow = heading?.querySelector('.panel-chevron')
      const title = heading?.querySelector('.panel-title')

      if (!heading || !arrow || !title) {
        return false
      }
      const headingLeft = heading.getBoundingClientRect().left
      const paddingLeft = parseFloat(getComputedStyle(heading).paddingLeft)
      const arrowBounds = arrow.getBoundingClientRect()

      return (
        arrowBounds.width > 0 &&
        Math.abs(arrowBounds.left - headingLeft - paddingLeft) < 1 &&
        title.getBoundingClientRect().left >= arrowBounds.right
      )
    })

    await accordionHeading.click()

    await accordion.getByText('按 Ctrl+S').waitFor()

    await accordion.scrollIntoViewIfNeeded()

    await capture('mixed-accordion')

    await accordionHeading.click()

    await accordion.getByText('按 Ctrl+S').waitFor({ state: 'hidden' })

    await mixedExamples.locator('.mixed-reminder').waitFor()

    assert.equal(await mixedExamples.locator('.pill').count(), 0)

    assert.doesNotMatch(
      await mixedExamples.innerText(),
      new RegExp('coder-mixed-v1'),
    )

    await page.locator('.assistant .tools-trigger').click()

    await page.locator('.plugin-add').first().waitFor()

    await page.getByText('小R同学 · 个人空间').waitFor()

    await page.waitForTimeout(400)

    await page.getByText('逐行去重', { exact: true }).first().waitFor()

    await capture('tools')

    await page.keyboard.press('Escape')

    await page.locator('.plugin-panel').waitFor({ state: 'hidden' })

    await page.setViewportSize({ width: 1530, height: 797 })

    await checkKnowledge()

    await checkAssistantName()

    await checkToolCreation()

    await page.locator('.settings-trigger:visible').click()

    await page.locator('.settings-category[aria-label="小R同学"]').click()

    const workspaceVisibility = page.getByRole('switch', {
      name: '在侧栏显示小R同学工作目录',
    })
    const workspaceEntry = page.locator(
      '[aria-controls="assistant-workspace-sessions"]',
    )

    await workspaceEntry.getByText('小R同学工作目录', { exact: true }).waitFor()

    assert.equal(await workspaceVisibility.getAttribute('aria-checked'), 'true')

    assert.ok(
      await workspaceEntry.evaluate(
        (element) =>
          !!(
            document
              .querySelector('[data-project-id="general-chat"]')
              ?.compareDocumentPosition(element) &
            Node.DOCUMENT_POSITION_FOLLOWING
          ),
      ),
    )

    await workspaceVisibility.click()

    await workspaceEntry.waitFor({ state: 'detached' })

    await page.locator('.settings-dialog [aria-label="关闭设置"]').click()

    await entry.click()

    await page.locator('.assistant [aria-label="新对话"]').click()

    await page.locator('.assistant textarea').first().fill('隐藏工作目录后继续')

    await page.locator('.assistant .submit-button').click()

    await page.getByText('测试回复已收到').first().waitFor()

    await page.locator('.settings-trigger:visible').click()

    await page.locator('.settings-category[aria-label="小R同学"]').click()

    await workspaceVisibility.click()

    const visibility = page.getByRole('switch', { name: '在侧栏显示小R同学' })
    const history = page.locator('.assistant-sessions')
    const sessionsBefore = await history.locator('.assistant-session').count()

    assert.ok(sessionsBefore > 0)

    assert.equal(await visibility.getAttribute('aria-checked'), 'true')

    await visibility.click()

    await entry.waitFor({ state: 'detached' })

    await history.waitFor({ state: 'detached' })

    await page.locator('.assistant').waitFor({ state: 'detached' })

    await visibility.click()

    await page.locator('.settings-dialog [aria-label="关闭设置"]').click()

    await entry.waitFor()

    await history.waitFor()

    await workspaceEntry.click()

    await page
      .locator(
        '#assistant-workspace-sessions .thread-button[title="隐藏工作目录后继续"]',
      )
      .click()

    await page
      .locator('.assistant .mine')
      .getByText('隐藏工作目录后继续')
      .waitFor()

    assert.equal(
      await history.locator('.assistant-session').count(),
      sessionsBefore,
    )
  } catch (e) {
    console.log((await page.locator('body').innerText()).slice(-450))

    await capture('error')
    throw e
  }
})
