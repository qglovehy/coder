import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { WorkspacePlugins } from '../../../packages/plugin-harness/src/WorkspacePlugins'
import {
  toolBuildExample,
  toolUpdateTarget,
  recentAssistantTools,
  routingProblem,
  executeSteps,
  planSteps,
  type Capability,
  type AssistantHost,
} from '../src/services/AssistantWorkflow'
import { PersonalAssistant } from '../src/services/PersonalAssistant'
import { KnowledgeModelOutputLimitError } from '../src/services/KnowledgeModels'
import { randomUUID } from 'node:crypto'

const rows = [
  { id: 'first', op: 'split', text: 'b,a,b', arg: ',', from: [] },
  { id: 'second', op: 'split', text: 'c,a', arg: ',', from: [] },
  { id: 'combine', op: 'unique', from: ['first', 'second'] },
  { id: 'sorted', op: 'sort', from: ['combine'] },
  { id: 'total', op: 'count', from: ['combine'] },
]
const text = '将 b,a,b 和 c,a 合并去重排序并统计行数'

test('根据实际只读目录判定缺少的来源，不依赖预设工具或业务主题', () => {
  const plan = {
    information: {
      topic: 'general',
      readTool: { tool: 'inventory__list_stock', arguments: {} },
    },
  }
  const catalog = { sources: [], tools: [], readTools: [] }
  const request = '做一个能读取库存和校验库存差异的功能'

  assert.equal(
    routingProblem(plan, catalog, request, true)?.readSourceUnavailable,
    true,
  )

  assert.equal(
    routingProblem(
      plan,
      {
        ...catalog,
        readTools: [
          {
            name: plan.information.readTool.tool,
            description: '读取库存',
            inputSchema: {},
          },
        ],
      },
      request,
      true,
    ),
    undefined,
  )
})

test('工具调度在执行前纠正不匹配的选择，最多重选一次', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'assistant-routing-'))
  const today = {
    pluginId: 'fixed',
    name: '今日新闻',
    description: '只提供当天数据',
    input: 'none',
    status: 'ready',
  }
  const query = {
    pluginId: 'query',
    name: '按日期查询',
    input: 'text',
    status: 'ready',
  }
  const runs: unknown[] = []
  let removed = false
  const source = { name: '即时新闻', url: 'https://example.org/feed' }
  const host: AssistantHost = {
    request: async <T>(action: string, input?: unknown) => {
      if (action === 'assistant.toolCatalog') {
        return {
          tools: removed ? [] : [today, query],
          sources: [source],
          readTools: [{ name: 'weather__query' }],
        } as T
      }

      if (action === 'assistant.readTool') {
        assert.deepEqual(agent.state().turns.at(-1)?.toolCall, {
          name: 'weather__query',
          status: 'running',
        })
        throw new Error('查询超时')
      }

      if (action === 'assistant.catalog') {
        return [] as T
      }

      if (action === 'assistant.createTool') {
        if (removed) {
          assert.partialDeepStrictEqual(input, {
            definition: { recipe: { source: { url: source.url } } },
          })

          return {
            ...today,
            pluginId: 'new',
            created: true,
            version: '1.0.0',
          } as T
        }

        return {
          ...query,
          pluginId: 'range',
          created: true,
          version: '1.0.0',
          description: '按时间范围筛选',
        } as T
      }

      if (action === 'assistant.runTool') {
        runs.push(input)

        return { text: '测试数据' } as T
      }
      throw new Error(action)
    },
  }
  let plans = 0
  const agent = new PersonalAssistant(
    join(root, 'state.json'),
    {
      list: () => [{ id: 'model', label: 'model' }],
      complete: async (_, _prompt, input) => {
        plans++
        const { message, routingError, name, run, toolCatalog } =
          JSON.parse(input)

        if (removed) {
          if (name) {
            assert.deepEqual(run, {})

            return JSON.stringify({
              definition: {
                name,
                description: '读取即时新闻',
                recipe: {
                  type: 'code',
                  input: 'none',
                  source: { url: source.url },
                  code: '({source}) => source',
                },
              },
              sample: { source: '样本', expected: '样本' },
            })
          }

          assert.deepEqual(toolCatalog.tools, [])

          if (message === '天气如何') {
            return JSON.stringify({ answer: '请提供城市名称。' })
          }

          if (message === '获取实时库存') {
            return JSON.stringify(
              routingError
                ? { answer: '请提供库存数据来源。' }
                : { missingTool: '查询库存' },
            )
          }

          if (!routingError) {
            return JSON.stringify({
              answer: '当前没有可用的新闻查询工具，无法获取今日新闻。',
            })
          }

          assert.match(routingError.reason, new RegExp('来源'))

          return JSON.stringify({
            buildTools: [
              { name: '新闻查询', requirements: '筛选今日新闻', run: {} },
            ],
          })
        }

        if (message === '查询天气') {
          return JSON.stringify({
            readTool: { tool: 'weather__query', arguments: {} },
          })
        }

        if (name === '范围筛选') {
          assert.deepEqual(run, { text: '上周' })

          return JSON.stringify({
            definition: {
              name,
              description: '按时间范围筛选',
              recipe: { type: 'code', input: 'text', code: '({text}) => text' },
            },
            sample: { text: '上周', expected: '上周' },
          })
        }

        if (routingError && message === '查上周的记录') {
          return JSON.stringify({
            buildTools: [
              {
                name: '范围筛选',
                requirements: '按时间范围筛选',
                run: { text: '上周' },
              },
            ],
          })
        }

        if (routingError && message === '获取昨日新闻') {
          return JSON.stringify({
            runTool: { pluginId: 'query', text: '昨日' },
          })
        }

        if (routingError && message === '昨天的新闻') {
          return JSON.stringify({ answer: '请提供覆盖昨天的数据源。' })
        }

        return JSON.stringify({
          runTool: {
            pluginId: 'fixed',
            ...(message === '获取昨日新闻' && { text: '昨日' }),
          },
        })
      },
    },
    () => {},
    host,
  )

  t.after(() => {
    agent.close()

    rmSync(root, { recursive: true, force: true })
  })
  /** 向测试工作流提交用户消息。
   * @param message 用户原始消息。
   */
  async function send(message: string) {
    agent.apply({
      kind: 'send',
      requestId: randomUUID(),
      revision: agent.state().revision,
      session: randomUUID(),
      text: message,
      fallback: { id: 'model', effort: '' },
    })

    for (let i = 0; i < 100; i++) {
      const turn = agent.state().turns.at(-1)!

      if (turn.reply || turn.error) {
        return turn
      }

      await delay(10)
    }
    throw new Error('等待答复超时')
  }

  assert.equal((await send('获取昨日新闻')).reply, '测试数据')

  assert.equal((await send('昨天的新闻')).reply, '请提供覆盖昨天的数据源。')
  const rejected = await send('前天的新闻')

  assert.match(rejected.error || '', new RegExp('今日新闻'))

  assert.equal(rejected.toolCall, undefined)

  assert.equal((await send('获取今日新闻')).reply, '测试数据')

  assert.equal(plans, 7)
  const failed = await send('查询天气')

  assert.match(failed.error || '', new RegExp('查询超时'))

  assert.deepEqual(failed.toolCall, {
    name: 'weather__query',
    status: 'failed',
  })
  const created = await send('查上周的记录')

  assert.equal(created.toolCreations?.[0].execution?.status, 'completed')

  removed = true
  const before = plans
  const rebuilt = await send('获取今日新闻')

  assert.equal(rebuilt.toolCreations?.[0].execution?.status, 'completed')

  assert.equal(plans, before + 3)

  assert.equal((await send('天气如何')).reply, '请提供城市名称。')

  assert.equal(plans, before + 4)

  assert.equal((await send('获取实时库存')).reply, '请提供库存数据来源。')

  assert.equal(plans, before + 6)

  assert.deepEqual(runs, [
    { pluginId: 'query', arguments: { text: '昨日' } },
    { pluginId: 'fixed', arguments: {} },
    { pluginId: 'range', arguments: { text: '上周' } },
    { pluginId: 'new', arguments: {} },
  ])
})

test('真实宿主按需创建、同工具多次并行、跨步骤传值、失败重启从原处继续', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'assistant-graph-'))
  const port = new WorkspacePlugins(join(root, 'host'), {
    conversation: () => undefined,
    changed: () => {},
    enqueue: async () => assert.fail(),
  })
  const harness = port.harness
  const catalog = await harness.request<Capability[]>('assistant.catalog')
  const plans = () => planSteps(rows, text, catalog)
  const calls: string[] = []
  let active = 0
  let max = 0
  let fail = true
  const host: AssistantHost = {
    request: async <T>(action: string, input: Record<string, unknown> = {}) => {
      if (action !== 'assistant.run') {
        return harness.request<T>(action, input)
      }

      calls.push(String(input.op))

      active++

      max = Math.max(active, max)

      try {
        await delay(15)

        if (input.op === 'sort' && fail) {
          throw new Error('校验未通过')
        }

        return await harness.request<T>(action, input)
      } finally {
        active--
      }
    },
  }
  const start = () =>
    new PersonalAssistant(
      join(root, 'state.json'),
      {
        list: () => [{ id: 'model', label: 'model' }],
        complete: async () => JSON.stringify({ steps: rows }),
      },
      () => {},
      host,
    )
  let agent = start()

  t.after(async () => {
    agent.close()

    port.close()

    await delay(200)

    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const finished = async () => {
    for (let i = 0; i < 200; i++) {
      const turn = agent.state().turns.at(-1)!

      if (turn.reply || turn.error) {
        return turn
      }

      await delay(30)
    }
    throw new Error('执行超时')
  }
  const id = randomUUID()

  agent.apply({
    kind: 'send',
    requestId: id,
    revision: 0,
    text,
    session: randomUUID(),
    fallback: { id: 'model', effort: '' },
  })
  const failed = await finished()

  assert.match(failed.error || '', new RegExp('任务未完成'))

  assert.equal(failed.reply, undefined)

  assert.ok(failed.completedAt && failed.completedAt >= failed.startedAt)

  assert.equal(failed.steps?.find((s) => s.id === 'total')?.result, '3')

  assert.equal(max, 2)

  assert.equal(calls.filter((c) => c === 'split').length, 2)

  agent.close()

  agent = start()

  fail = false
  const before = calls.length

  agent.apply({
    kind: 'retry',
    target: id,
    requestId: randomUUID(),
    revision: agent.state().revision,
  })
  const retry = agent.state().turns.at(-1)!

  assert.equal(retry.startedAt, failed.startedAt)

  assert.equal(retry.completedAt, undefined)

  assert.ok(retry.retryStartedAt && retry.retryStartedAt >= failed.completedAt)

  const done = await finished()

  assert.ok(done.completedAt && done.completedAt >= retry.retryStartedAt)

  assert.equal(done.reply, 'a\nb\nc\n\n3')

  assert.deepEqual(calls.slice(before), ['sort'])

  assert.ok(
    done.steps?.every((s) => s.status === 'verified' && s.version === '1.0.0'),
  )

  assert.equal(
    (await harness.list()).filter((p) => p.manifest.id.startsWith('r-text-'))
      .length,
    4,
  )

  assert.equal(
    await executeSteps(host, plans(), () => {}, new AbortController().signal),
    done.reply,
  )
  const pluginId = 'r-text-unique'
  const info = await harness.request<{ digest: string }>('assistant.prepare', {
    op: 'unique',
  })

  await assert.rejects(
    harness.request('assistant.repair', { op: 'unique', digest: 'stale' }),
  )

  await harness.request('assistant.repair', {
    op: 'unique',
    digest: info.digest,
  })

  assert.deepEqual(
    await harness.request('tool.call', {
      name: pluginId + '__run',
      arguments: { text: 'x\nx' },
    }),
    { text: 'x' },
  )

  await harness.request('enable', { pluginId, enabled: false })

  await assert.rejects(
    harness.request('assistant.prepare', { op: 'unique' }),
    new RegExp('启用'),
  )

  await harness.request('remove', { pluginId })

  await assert.rejects(
    harness.request('assistant.prepare', { op: 'unique' }),
    new RegExp('已删除'),
  )

  await assert.rejects(
    harness.request('assistant.prepare', { op: '../escape' }),
  )

  for (const row of catalog.filter((row) => row.op !== 'unique')) {
    await harness.request('assistant.prepare', { op: row.op })
  }
})

test('拒绝循环、伪造输入和未授权参数，异常步骤独立重试并校验版本', async () => {
  const catalog: Capability[] = [
    { op: 'sort', name: '排序', parameter: false, status: 'ready' },
  ]
  const base = { op: 'sort', id: 'a', from: [], text: 'a' }

  for (const item of [
    { ...base, text: 'other' },
    { ...base, path: 'x' },
    { ...base, arg: 'x' },
    { op: 'sort', id: 'a', from: ['a'] },
    { ...base, op: 'unknown' },
  ]) {
    assert.throws(() => planSteps([item], 'a', catalog))
  }
  const meta = { pluginId: 'sample', version: '1', digest: 'test' }
  let n = 0
  const host: AssistantHost = {
    request: async <T>(action: string) => {
      if (action === 'assistant.prepare' || action === 'assistant.repair') {
        return meta as T
      }

      if (++n === 1) {
        throw new Error('暂时不可用')
      }

      return { ...meta, text: 'a', version: n === 2 ? '1' : '2' } as T
    },
  }
  const steps = planSteps([base], 'a', catalog)

  assert.equal(
    await executeSteps(host, steps, () => {}, new AbortController().signal),
    'a',
  )

  assert.equal(steps[0].attempts, 2)

  assert.equal(steps[0].recovered, true)

  await assert.rejects(
    executeSteps(
      host,
      planSteps([base], 'a', catalog),
      () => {},
      new AbortController().signal,
    ),
    new RegExp('版本'),
  )
})

test('只允许修改本会话指明的工具，拒绝同名、错误指代和模型擅自改写', () => {
  const tool = {
    pluginId: 'r-tool-news',
    name: '每日新闻',
    digest: 'digest',
    status: 'ready' as const,
    version: '1.0.0',
    description: '新闻',
  }
  const other = { ...tool, pluginId: 'r-tool-other', name: '周报' }
  const catalog = { tools: [tool, other], sources: [] }
  const turn = {
    id: 'new',
    session: 'session1',
    model: { id: 'm', effort: '' },
    startedAt: 0,
    text: '这个工具 获取新闻 不带图 改一下',
  }
  const recent = recentAssistantTools(
    [
      { ...turn, id: 'old', tool },
      { ...turn, id: 'other', session: 'session2', tool: other },
      turn,
    ],
    turn,
  )

  assert.deepEqual(recent, [tool])

  assert.equal(toolUpdateTarget(turn.text, catalog, recent), tool)

  assert.equal(
    toolUpdateTarget('完善周报工具', catalog, recent, {
      pluginId: other.pluginId,
    }),
    other,
  )

  assert.equal(
    toolUpdateTarget('保留原版，另建一个改进版', catalog, recent),
    undefined,
  )

  assert.throws(
    () =>
      toolUpdateTarget(
        '修改每日新闻',
        { ...catalog, tools: [tool, { ...other, name: tool.name }] },
        recent,
      ),
    new RegExp('无法确定'),
  )

  assert.throws(
    () => toolUpdateTarget(turn.text, catalog, [tool, other]),
    new RegExp('无法确定'),
  )

  assert.throws(
    () => toolUpdateTarget(turn.text, catalog, []),
    new RegExp('无法确定'),
  )

  assert.throws(
    () =>
      toolUpdateTarget(turn.text, catalog, recent, {
        pluginId: other.pluginId,
      }),
    new RegExp('无法确定'),
  )

  assert.throws(
    () =>
      toolUpdateTarget('不要修改这个工具', catalog, recent, {
        pluginId: tool.pluginId,
      }),
    new RegExp('未修改'),
  )

  assert.throws(
    () =>
      toolUpdateTarget('获取今日新闻', catalog, recent, {
        pluginId: tool.pluginId,
      }),
    new RegExp('请明确'),
  )
})

test('修改原工具先验证样本，失败保留旧版，成功沿用编号，重启不重复登记', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'assistant-update-'))
  const start = () =>
    new WorkspacePlugins(root, {
      conversation: () => undefined,
      changed: () => {},
      enqueue: async () => assert.fail(),
    })
  let port = start()

  t.after(async () => {
    port.close()

    await delay(200)

    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const original = await port.harness.request<{
    pluginId: string
    digest: string
  }>('assistant.createTool', toolBuildExample)
  const { pluginId, digest } = original
  const run = () =>
    port.harness.request<{ text: string }>('assistant.runTool', {
      pluginId,
      arguments: { text: 'b\na\nb' },
    })
  const definition = {
    ...toolBuildExample.definition,
    recipe: {
      type: 'code',
      input: 'text',
      code: '({text}) => [...new Set(text.split("\\n"))].sort().join("\\n")',
    },
  }
  const sample = { text: 'b\na\nb', expected: 'a\nb' }
  const update = (expected = sample.expected) =>
    port.harness.request<{ pluginId: string; version: string }>(
      'assistant.updateTool',
      { pluginId, digest, definition, sample: { ...sample, expected } },
    )

  await assert.rejects(update('错误'), new RegExp('样本验证'))

  assert.equal((await run()).text, 'b\na')
  const updated = await update()

  assert.equal(updated.pluginId, pluginId)

  assert.equal(updated.version, '1.0.1')

  await assert.rejects(update(), new RegExp('变化'))

  port.close()

  await delay(200)

  port = start()

  assert.equal((await run()).text, 'a\nb')
  const duplicate = await port.harness.request<{
    pluginId: string
    created: boolean
  }>('assistant.createTool', { definition, sample })

  assert.equal(duplicate.pluginId, pluginId)

  assert.equal(duplicate.created, false)

  await port.harness.request('enable', { pluginId, enabled: false })

  await assert.rejects(update(), new RegExp('启用'))
})

test('注册自定义工具后跨宿主复用，重复创建只保留一份，停用和删除后拒绝重建', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'assistant-create-'))
  const start = () =>
    new WorkspacePlugins(root, {
      conversation: () => undefined,
      changed: () => {},
      enqueue: async () => assert.fail(),
    })
  let port = start()

  t.after(async () => {
    port.close()

    await delay(200)

    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })

  const definition = {
    name: '计算含税总额',
    description: '求和后按百分比税率计算含税总额',
    recipe: {
      type: 'code',
      input: 'text',
      code: '({text}) => { const [rate, ...amounts] = text.split(",").map(Number); return (amounts.reduce((sum, amount) => sum + amount, 0) * (1 + rate / 100)).toFixed(2) }',
    },
  }
  const sample = { text: '13,100,200', expected: '339.00' }
  const create = (expected = sample.expected) =>
    port.harness.request<{
      pluginId: string
      created: boolean
    }>('assistant.createTool', { definition, sample: { ...sample, expected } })

  await assert.rejects(
    port.harness.request('assistant.createTool', {
      definition: {
        name: definition.name,
        version: '1',
        recipe: definition.recipe,
      },
      sample,
    }),
    new RegExp('definition 缺少 description，多出 version'),
  )

  await assert.rejects(create('错误结果'), new RegExp('样本验证'))

  await assert.rejects(
    port.harness.request('assistant.createTool', {
      definition: {
        ...definition,
        recipe: { ...definition.recipe, code: '() => process.cwd()' },
      },
      sample,
    }),
    new RegExp('工具代码出错'),
  )

  await assert.rejects(
    port.harness.request('assistant.createTool', {
      definition: {
        ...definition,
        recipe: { ...definition.recipe, code: '() => { for (;;) {} }' },
      },
      sample,
    }),
    new RegExp('超出运行时间'),
  )

  assert.equal(
    (await port.harness.list()).some(
      ({ manifest }) => manifest.name === definition.name,
    ),
    false,
  )
  const [first, second] = await Promise.all([create(), create()])

  assert.equal(first.created, true)

  assert.equal(second.created, false)

  assert.equal(first.pluginId, second.pluginId)

  const pluginId = first.pluginId

  await port.harness.request('view', { pluginId })
  const panel = await port.harness.request<{ cards: { text: string }[] }>(
    'invoke',
    {
      pluginId,
      action: 'run',
      input: { text: sample.text },
    },
  )

  assert.equal(panel.cards[0].text, sample.expected)

  port.close()

  await delay(200)

  port = start()

  assert.deepEqual(
    await port.harness.request('tool.call', {
      name: pluginId + '__run',
      arguments: { text: '25,4,12' },
    }),
    { text: '20.00' },
  )

  await assert.rejects(
    port.harness.request('tool.call', {
      name: pluginId + '__run',
      arguments: { text: 'x', path: '..' },
    }),
    new RegExp('参数无效'),
  )

  await port.harness.request('enable', { pluginId, enabled: false })

  await assert.rejects(create(), new RegExp('启用或修复'))
  const folder = readdirSync(join(root, 'installed')).find((name) =>
    name.startsWith(pluginId),
  )!

  writeFileSync(
    join(root, 'installed', folder, 'index.mjs'),
    'throw Error("unexpected import")',
  )

  await port.harness.request('enable', { pluginId, enabled: true })
  const invalid = (await port.harness.list()).find(
    ({ manifest }) => manifest.id === pluginId,
  )

  assert.equal(invalid?.status, 'error')

  assert.match(invalid?.error || '', new RegExp('文件发生变化'))

  await port.harness.request('enable', { pluginId, enabled: false })

  await port.harness.request('remove', { pluginId })

  await assert.rejects(create(), new RegExp('已删除'))
})

test('手动导入的只读工具可供小 R 直接调用和创建新工具，停用后停止读取', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'assistant-source-'))
  const port = new WorkspacePlugins(join(root, 'host'), {
    conversation: () => undefined,
    changed: () => {},
    enqueue: async () => assert.fail(),
  })

  t.after(async () => {
    port.close()

    await delay(200)

    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const path = join(root, 'manual')

  mkdirSync(path)

  writeFileSync(
    join(path, 'plugin.json'),
    JSON.stringify({
      apiVersion: 1,
      id: 'mock-mail',
      name: '测试邮箱',
      entry: 'index.mjs',
      version: '1',
      capabilities: [],
    }),
  )

  writeFileSync(
    join(path, 'index.mjs'),
    `export const createPlugin = () => ({
    toolResultFormat: 'mcp',
    tools: [
      {name: 'read', description: '查询收件箱', inputSchema: {type: 'object'}, annotations: {readOnlyHint: true}},
      {name: 'remove', description: '删除邮件', inputSchema: {type: 'object'}}
    ],
    callTool(name) {
      if (name !== 'read') throw new Error('unexpected operation')
      return {content: [{type: 'text', text: '发票已寄出'}]}
    }
  })`,
  )

  await port.harness.request('install', { path })
  const catalog = () =>
    port.harness.request<{ readTools: { name: string }[] }>(
      'assistant.toolCatalog',
    )

  assert.deepEqual((await catalog()).readTools, [])

  await port.harness.request('enable', { pluginId: 'mock-mail', enabled: true })

  assert.deepEqual(
    (await catalog()).readTools.map(({ name }) => name),
    ['mock-mail__read'],
  )

  const source = { tool: 'mock-mail__read', arguments: {} }

  assert.deepEqual(await port.harness.request('assistant.readTool', source), {
    text: '发票已寄出',
  })

  const create = await port.harness.request<{ pluginId: string }>(
    'assistant.createTool',
    {
      definition: {
        name: '获取收件箱标题',
        description: '通过已连接邮箱读取标题',
        recipe: {
          type: 'code',
          input: 'none',
          code: '({source}) => JSON.parse(source).content.map(item => item.text).join("\\n")',
          source,
        },
      },
      sample: {
        source: '{"content":[{"text":"样本标题"}]}',
        expected: '样本标题',
      },
    },
  )
  const run = () =>
    port.harness.request('tool.call', {
      name: create.pluginId + '__run',
      arguments: {},
    })

  assert.deepEqual(await run(), { text: '发票已寄出' })

  await port.harness.request('enable', {
    pluginId: 'mock-mail',
    enabled: false,
  })

  await assert.rejects(run(), new RegExp('来源工具不可用'))
})

test('小R把工具交给 Codex 编写，宿主复验后才允许安装和运行', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'assistant-validation-'))
  const port = new WorkspacePlugins(join(root, 'host'), {
    conversation: () => undefined,
    changed: () => {},
    enqueue: async () => assert.fail(),
  })
  const attempts: string[] = []
  const corrections: Record<string, string> = {}
  const names = ['标题去重', '转大写', '错误样本', '格式错误', '越权来源']
  const model = 'cli:codex2:fixture'
  const alternate = 'cli:codex2:backup'
  const quotaCalls: string[] = []
  const sessions = new Map<string, unknown>()
  const agent = new PersonalAssistant(
    join(root, 'state.json'),
    {
      list: () => [{ id: model, label: 'fixture' }],
      complete: async () => assert.fail('任务不应交给文本模型接口'),
      alternatives: () => [
        { id: alternate, provider: 'codex2', model: 'backup', effort: 'high' },
      ],
      executeAssistant: async (
        id,
        _prompt,
        input,
        _effort,
        _signal,
        options,
      ) => {
        const { name, validationError, previousOutput } = JSON.parse(input)

        if (!options?.example) {
          assert.equal(id, model)

          assert.equal(name, undefined)

          return JSON.stringify({
            buildTools: names.map((toolName) => ({
              name: toolName,
              requirements: toolName,
              run: { text: 'b\na\nb' },
            })),
          })
        }

        assert.ok(options.continuation)

        if (sessions.has(name)) {
          assert.equal(options.continuation, sessions.get(name))
        } else {
          sessions.set(name, options.continuation)
        }

        if (name === '标题去重' && validationError) {
          quotaCalls.push(id)

          if (id === model) {
            throw new Error('usage limit reached')
          }

          assert.equal(id, alternate)
        } else {
          assert.equal(id, model)
        }

        attempts.push(name)
        const example = JSON.parse(options.example)

        assert.deepEqual(example, toolBuildExample)

        if (validationError) {
          assert.ok(previousOutput)

          corrections[name] = validationError
        }

        if (name === '格式错误' || (name === '标题去重' && !validationError)) {
          return '{"definition":{"recipe":{"code":"bad\\s"}}}'
        }

        if (name === '标题去重') {
          return JSON.stringify(example)
        }

        example.definition.name = name

        if (name === '越权来源') {
          return JSON.stringify({
            definition: {
              ...example.definition,
              recipe: {
                ...example.definition.recipe,
                source: { url: 'https://example.org/unauthorized' },
              },
            },
            sample: { ...example.sample, source: '样本' },
          })
        } else {
          example.definition.recipe.code =
            name === '错误样本'
              ? '({text}) => text.trim()'
              : validationError
                ? '({text}) => text.toUpperCase()'
                : '({text}) => {'

          example.sample = { text: 'abc', expected: 'ABC' }
        }

        return JSON.stringify(example)
      },
    },
    () => {},
    port.harness,
  )

  t.after(async () => {
    agent.close()

    port.close()

    await delay(200)

    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })

  agent.apply({
    kind: 'send',
    requestId: randomUUID(),
    revision: 0,
    session: randomUUID(),
    fallback: { id: model, effort: '' },
    text: '创建五个工具并执行：b\na\nb',
  })

  for (let i = 0; i < 400 && !agent.state().turns[0].reply; i++) {
    await delay(25)
  }
  const jobs = agent.state().turns[0].toolCreations!

  assert.deepEqual(attempts, [
    '标题去重',
    '标题去重',
    '转大写',
    '转大写',
    ...Array(4).fill('错误样本'),
    ...Array(4).fill('格式错误'),
    '越权来源',
  ])

  assert.match(corrections.标题去重, new RegExp('JSON'))

  assert.deepEqual(quotaCalls, [model, alternate])

  assert.match(corrections.转大写, new RegExp('语法错误'))

  assert.match(corrections.错误样本, new RegExp('expected'))

  assert.deepEqual(
    jobs.map((job) => job.status),
    ['created', 'created', 'failed', 'failed', 'failed'],
  )

  assert.equal(jobs[0].execution?.text, 'b\na')

  assert.equal(jobs[1].execution?.text, 'B\nA\nB')

  assert.match(jobs[2].error || '', new RegExp('自动补做 3 轮.*样本验证'))

  assert.match(jobs[3].error || '', new RegExp('自动补做 3 轮.*JSON'))

  assert.match(jobs[4].error || '', new RegExp('HTTPS'))
  const catalog = await port.harness.request<{ tools: { name: string }[] }>(
    'assistant.toolCatalog',
  )

  assert.deepEqual(
    catalog.tools.map((tool) => tool.name).sort(),
    names.slice(0, 2).sort(),
  )
})

test('逐项保存创建进度，样本失败和模型超限均保留真实结果', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'assistant-progress-'))
  const port = new WorkspacePlugins(join(root, 'host'), {
    conversation: () => undefined,
    changed: () => {},
    enqueue: async () => assert.fail(),
  })
  const codeByName = {
    去重排序: {
      code: '({text}) => [...new Set(text.split("\\n"))].sort().join("\\n")',
      expected: 'a\nb',
    },
    去重: {
      code: `({text}) => {
        const items = [...new Set(text.split("\\n"))]
        const raw = items.join("\\n")
        if (items[0] === '甲') return {text: raw, coderBlocks: [{type: 'list', items}]}
        if (items[0] === '丙') return {text: raw, coderBlocks: [{type: 'unknown'}]}
        return raw
      }`,
      expected: 'b\na',
    },
    计数: {
      code: '({text}) => String(text.split("\\n").length)',
      expected: '错误',
    },
    排序: {
      code: '({text}) => text.split("\\n").sort().join("\\n")',
      expected: 'a\na\nb',
    },
  } as const
  const make = (name: keyof typeof codeByName, run?: { text: string }) => ({
    name,
    requirements: name,
    ...(run && { run }),
  })
  const plans = [
    make('去重', { text: 'b\na\nb' }),
    make('计数'),
    make('排序'),
    make('去重', { text: '不在本轮消息里' }),
  ]
  const snapshots: string[][] = []
  let definitionChecks = 0
  let sortCalls = 0
  let formatCalls = 0
  const path = join(root, 'state.json')
  const changes = new EventEmitter()
  const start = () =>
    new PersonalAssistant(
      path,
      {
        list: () => [{ id: 'model', label: 'model' }],
        complete: async (_id, _prompt, input) => {
          const {
            name,
            requirements,
            toolResults,
            message,
            toolCatalog,
            routingError,
          } = JSON.parse(input)

          if (!name && message === '把这三行去重排序：b\na\na') {
            assert.deepEqual(toolCatalog.tools, [])

            return JSON.stringify(
              routingError
                ? { buildTools: [make('去重排序', { text: 'b\na\na' })] }
                : { answer: '没有可用的排序工具。' },
            )
          }

          if (toolResults) {
            formatCalls++

            if (formatCalls === 2) {
              throw new Error('模拟排版失败')
            }

            return JSON.stringify({
              answer: [
                '```coder-mixed-v1',
                JSON.stringify({
                  type: 'list',
                  items: toolResults[0].text.split('\n'),
                }),
                '```',
              ].join('\n'),
            })
          }

          if (['b\na\nb', '甲\n乙\n甲', '丙\n丁\n丙'].includes(message)) {
            return JSON.stringify({
              runTool: {
                pluginId: toolCatalog.tools[0].pluginId,
                text: message,
              },
            })
          }

          if (!name) {
            return JSON.stringify({ buildTools: plans })
          }

          assert.equal(requirements, name)

          if (name === '排序') {
            sortCalls++

            throw new KnowledgeModelOutputLimitError('模型达到输出长度上限')
          }
          const { code, expected } = codeByName[name as keyof typeof codeByName]

          if (name === '去重排序') {
            definitionChecks++

            if (definitionChecks === 2) {
              assert.match(
                JSON.parse(input).validationError,
                new RegExp('definition 多出 version'),
              )
            }
          }

          return JSON.stringify({
            definition: {
              ...(name === '去重排序' &&
                definitionChecks === 1 && { version: '1.0.0' }),
              name,
              description: name,
              recipe: { type: 'code', input: 'text', code },
            },
            sample: { text: 'b\na\na', expected },
          })
        },
      },
      () => {
        const entries = agent.state().turns[0]?.toolCreations

        if (entries) {
          snapshots.push(entries.map(({ status }) => status))
        }

        if (agent.state().turns.at(-1)?.completedAt) {
          changes.emit('completed')
        }
      },
      port.harness,
    )
  let agent = start()
  const waitForReply = async () => {
    if (!agent.state().turns.at(-1)?.completedAt) {
      await once(changes, 'completed', { signal: AbortSignal.timeout(20000) })
    }
  }

  t.after(async () => {
    agent.close()

    port.close()

    await delay(200)

    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })

  agent.apply({
    kind: 'send',
    requestId: randomUUID(),
    revision: 0,
    session: randomUUID(),
    fallback: { id: 'model', effort: '' },
    text: '创建去重、计数和排序三个工具并处理：b\na\nb',
  })

  await waitForReply()

  assert.ok(agent.state().turns[0].reply)

  assert.equal(sortCalls, 1)

  assert.deepEqual(snapshots[0], ['creating', 'waiting', 'waiting', 'waiting'])

  assert.ok(
    snapshots.some(
      (snapshot) => snapshot.join() === 'created,failed,creating,waiting',
    ),
  )
  const finished = agent.state().turns[0].toolCreations

  assert.deepEqual(
    finished?.map(({ status }) => status),
    ['created', 'failed', 'failed', 'existing'],
  )

  assert.match(finished?.[1].error || '', new RegExp('样本验证'))

  assert.deepEqual(finished?.[0].execution, {
    status: 'completed',
    text: 'b\na',
  })

  assert.equal(finished?.[2].errorCode, 'model-output-limit')

  assert.match(finished?.[2].error || '', new RegExp('换一个模型'))

  assert.match(finished?.[3].execution?.text || '', new RegExp('本次用户消息'))

  agent.close()

  agent = start()

  assert.deepEqual(agent.state().turns[0].toolCreations, finished)

  for (const [enabled, expectedCalls] of [
    [false, 0],
    [true, 1],
    [true, 2],
  ] as const) {
    agent.apply({
      kind: 'send',
      requestId: randomUUID(),
      revision: agent.state().revision,
      session: randomUUID(),
      fallback: { id: 'model', effort: '' },
      text: 'b\na\nb',
      ...(enabled && { presentationVersion: 1 }),
    })

    await waitForReply()
    const turn = agent.state().turns.at(-1)

    assert.equal(turn?.reply, 'b\na')

    assert.equal(formatCalls, expectedCalls)

    assert.equal(
      turn?.presentation?.sections[0].blocks[0].type,
      expectedCalls === 1 ? 'list' : undefined,
    )
  }

  for (const [message, enabled, owned] of [
    ['甲\n乙\n甲', true, true],
    ['甲\n乙\n甲', false, true],
    ['丙\n丁\n丙', true, false],
  ] as const) {
    agent.apply({
      kind: 'send',
      requestId: randomUUID(),
      revision: agent.state().revision,
      session: randomUUID(),
      fallback: { id: 'model', effort: '' },
      text: message,
      ...(enabled && { presentationVersion: 1 }),
    })

    await waitForReply()
    const turn = agent.state().turns.at(-1)

    assert.equal(turn?.reply, message.slice(0, 3))

    assert.equal(
      turn?.toolPresentation?.sections[0].blocks[0].type,
      owned ? 'list' : undefined,
    )

    assert.equal(
      turn?.presentation?.sections[0].blocks[0].type,
      owned ? undefined : 'list',
    )

    assert.equal(formatCalls, owned ? 2 : 3)
  }

  const pluginId = finished![0].tool!.pluginId

  await port.harness.request('enable', { pluginId, enabled: false })

  await port.harness.request('remove', { pluginId })

  agent.apply({
    kind: 'send',
    requestId: randomUUID(),
    revision: agent.state().revision,
    session: randomUUID(),
    fallback: { id: 'model', effort: '' },
    text: '把这三行去重排序：b\na\na',
  })

  await waitForReply()
  const replacement = agent.state().turns.at(-1)?.toolCreations?.[0]

  assert.equal(definitionChecks, 2)

  assert.equal(replacement?.status, 'created')

  assert.notEqual(replacement?.tool?.pluginId, pluginId)

  assert.deepEqual(replacement?.execution, {
    status: 'completed',
    text: 'a\nb',
  })
})
