import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { WorkspacePlugins } from '../../../packages/plugin-harness/src/WorkspacePlugins'
import type { PluginInfo } from '../../../packages/plugin-sdk/src/index'

test('个人空间无项目打开工具，样本只允许按固定标识读取，失败后仍能调用', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'assistant-test-'))
  const port = new WorkspacePlugins(join(root, 'host'), {
    conversation: () => undefined,
    changed: () => {},
    enqueue: async () => assert.fail(),
  })

  t.after(async () => {
    port.close()

    await delay(180)

    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const source = join(root, 'sample')

  mkdirSync(source)

  writeFileSync(
    join(source, 'plugin.json'),
    JSON.stringify({
      id: 'sample',
      apiVersion: 1,
      name: '样本',
      entry: 'index.mjs',
      version: '1.0.0',
      capabilities: [],
    }),
  )

  writeFileSync(join(source, 'sample.txt'), 'ok')

  writeFileSync(
    join(source, 'index.mjs'),
    `import {readFileSync} from 'node:fs'
export function createPlugin(){
function read(input){
if(input.id!=='sample'||Object.keys(input).length!==1) throw new Error('未授权')
return {text:readFileSync(new URL('./sample.txt',import.meta.url),'utf8')}
}
return {view:context=>({title:context?'项目':'个人'}),invoke:(_,input)=>read(input),tools:[{name:'read',description:'读取样本',inputSchema:{type:'object'}}],callTool:(_,input)=>read(input)}
}`,
  )
  const call = (name: string, input: object = {}) =>
    port.handle(
      'plugins.' + name,
      { scope: 'personal', pluginId: 'sample', ...input },
      new Set(),
    )

  await call('install', { path: source })

  await call('enable', { enabled: true })

  assert.deepEqual(await call('view'), { title: '个人' })

  await assert.rejects(
    call('view', { projectId: 'fake' }),
    new RegExp('个人空间'),
  )

  await assert.rejects(
    call('view', { scope: undefined, threadId: 'fake', projectId: 'fake' }),
  )

  await assert.rejects(
    call('invoke', { action: 'read', input: { id: '../other' } }),
    new RegExp('未授权'),
  )

  assert.deepEqual(
    await call('invoke', { action: 'read', input: { id: 'sample' } }),
    { text: 'ok' },
  )
  const read = () =>
    port.harness.request('tool.call', {
      name: 'sample__read',
      arguments: { id: 'sample' },
    })

  assert.deepEqual(await read(), { text: 'ok' })

  await call('enable', { enabled: false })

  await assert.rejects(read(), new RegExp('不可用'))
})

test('工具登记后可在个人空间授权，重启后仍可调用，失败和冲突不改变现有工具', async (t) => {
  const project = mkdtempSync(join(tmpdir(), 'coder-tested-tool-'))
  const storage = join(project, 'host')
  const ports: WorkspacePlugins[] = []

  /** 创建一个真实的工具服务，共用隔离的磁盘目录。 */
  function open() {
    const port = new WorkspacePlugins(storage, {
      conversation: () => undefined,
      changed: () => {},
      enqueue: async () => assert.fail(),
    })

    ports.push(port)

    return port
  }

  t.after(async () => {
    for (const port of ports) {
      port.close()
    }

    await delay(180)

    assert.ok(project.startsWith(join(tmpdir(), 'coder-tested-tool-')))

    rmSync(project, { recursive: true, force: true, maxRetries: 3 })
  })

  /** 为任务写入最小插件包。
   * @param taskId 本次创建任务标识。
   * @param entry 插件入口的内容。
   */
  function writeTool(taskId: string, entry: string) {
    const source = join(project, '.coder', 'tools', taskId)

    mkdirSync(source, { recursive: true })

    writeFileSync(
      join(source, 'plugin.json'),
      JSON.stringify({
        id: 'mock-account',
        apiVersion: 1,
        name: '模拟账号工具',
        entry: 'index.mjs',
        version: '1.0.0',
        capabilities: [],
      }),
    )

    writeFileSync(join(source, 'index.mjs'), entry)
  }

  let port = open()
  const signal = new AbortController().signal
  const publish = (taskId: string) =>
    port.publishTestedTool(project, taskId, signal)
  const list = () => port.harness.request<PluginInfo[]>('list')
  const read = () =>
    port.harness.request('tool.call', { name: 'mock-account__read' })
  const view = () =>
    port.handle(
      'plugins.view',
      { scope: 'personal', pluginId: 'mock-account' },
      new Set(),
    )
  const taskId = 'task-account'

  writeTool(
    taskId,
    'export const createPlugin = (api) => { api.save({ temporary: true }); return {} }',
  )

  await assert.rejects(publish(taskId), new RegExp('没有提供可调用的工具'))

  assert.ok(
    !(await list()).some(({ manifest }) => manifest.id === 'mock-account'),
  )

  const source = `export function createPlugin(api) {
  return {
    authorizationRequired: () => !api.load(),
    view: () => api.load() ? { title: '已授权' } : {
      title: '请授权', fields: [{ key: 'token', label: '授权码', type: 'secret' }],
      actions: [{ id: 'authorize', label: '授权' }]
    },
    invoke(action, { token }) {
      if (action !== 'authorize' || token !== 'mock-token') throw new Error('授权失败')
      api.save({ token: api.seal(token) })
      return { title: '已授权' }
    },
    tools: [{ name: 'read', description: '读取模拟账号数据', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }],
    callTool(_name, input) {
      if (!api.load()) throw new Error('请在工具中授权')
      if (api.unseal(api.load().token) !== 'mock-token') throw new Error('授权失败')
      return { text: api.testing || !input.query ? '模拟数据' : '本次查询：' + input.query }
    }
  }
}`

  writeTool(taskId, source)

  const accept = () => port.acceptTestedTool(project, taskId, true, signal)
  const use = () => port.useTestedTool(taskId, signal)
  const acceptancePath = join(
    project,
    '.coder',
    'tools',
    taskId,
    'coder-acceptance.json',
  )
  const definition = {
    tool: 'read',
    arguments: {},
    authorization: { action: 'authorize', input: { token: 'mock-token' } },
    runArguments: { query: '最新资料' },
  }

  writeFileSync(
    acceptancePath,
    JSON.stringify({ ...definition, expected: { text: '错误结果' } }),
  )

  await assert.rejects(accept(), new RegExp('实际调用结果与样本预期不符'))

  assert.ok(
    !(await list()).some(({ manifest }) => manifest.id === 'mock-account'),
  )

  writeFileSync(
    acceptancePath,
    JSON.stringify({ ...definition, expected: { text: '模拟数据' } }),
  )

  const link = {
    pluginId: 'mock-account',
    name: '模拟账号工具',
    needsAuthorization: true,
  }

  assert.deepEqual(await accept(), link)

  assert.deepEqual(await use(), link)

  assert.deepEqual(await accept(), link)
  const plugin = (await list()).find(
    ({ manifest }) => manifest.id === 'mock-account',
  )

  assert.equal(plugin?.enabled, true)

  assert.equal(plugin?.standalone, true)

  assert.equal(plugin?.status, 'ready')

  assert.match(JSON.stringify(await view()), new RegExp('请授权'))

  await assert.rejects(read(), new RegExp('请在工具中授权'))

  assert.deepEqual(
    await port.handle(
      'plugins.invoke',
      {
        scope: 'personal',
        pluginId: 'mock-account',
        action: 'authorize',
        input: { token: 'mock-token' },
      },
      new Set(),
    ),
    { title: '已授权' },
  )

  const stored = JSON.parse(
    readFileSync(join(storage, 'data', 'mock-account.json'), 'utf8'),
  )

  assert.match(stored.token, new RegExp('^v1\\.'))

  assert.ok(!JSON.stringify(stored).includes('mock-token'))

  assert.deepEqual(await use(), {
    ...link,
    needsAuthorization: false,
    text: '本次查询：最新资料',
  })

  writeTool('task-conflict', 'throw new Error("不应启动重名工具")')

  await assert.rejects(publish('task-conflict'), new RegExp('工具标识已被占用'))

  assert.equal(await publish(taskId), '模拟账号工具')

  assert.deepEqual(await read(), { text: '模拟数据' })

  port.close()

  await delay(180)

  port = open()

  assert.equal(
    (await list()).find(({ manifest }) => manifest.id === 'mock-account')
      ?.status,
    'ready',
  )

  assert.deepEqual(await view(), { title: '已授权' })

  assert.deepEqual(await read(), { text: '模拟数据' })

  await port.handle(
    'plugins.enable',
    { pluginId: 'mock-account', enabled: false },
    new Set(),
  )

  await assert.rejects(publish(taskId), new RegExp('这项任务已登记过'))

  await assert.rejects(read(), new RegExp('工具不可用'))

  await assert.rejects(use(), new RegExp('已验收的工具不可用'))
})
