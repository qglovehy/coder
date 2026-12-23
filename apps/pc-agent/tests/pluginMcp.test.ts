import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { WorkspacePlugins } from '../../../packages/plugin-harness/src/WorkspacePlugins'

test('真实 MCP stdio：工具发现、调用、停用通知与错误返回，不暴露宿主凭据', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-plugin-mcp-'))
  const taskId = 'task-mcp-echo'
  const source = join(root, '.coder', 'tools', taskId)

  mkdirSync(source, { recursive: true })

  writeFileSync(
    join(source, 'plugin.json'),
    JSON.stringify({
      apiVersion: 1,
      id: 'echo',
      name: '回声',
      version: '1',
      entry: 'index.mjs',
      capabilities: [],
    }),
  )

  writeFileSync(
    join(source, 'index.mjs'),
    `export function createPlugin() { return {
    tools: [{ name: 'echo', description: '返回输入', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }],
    callTool: (_name, input) => ({ text: input.text }) }; }`,
  )
  const port = new WorkspacePlugins(join(root, 'plugins'), {
    conversation: () => undefined,
    changed: () => {},
    enqueue: async () => assert.fail(),
  })
  const harness = port.harness
  const pending = new Map<
    number,
    {
      resolve: (value: Record<string, unknown>) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()
  let notifications = 0

  assert.equal(
    await port.publishTestedTool(root, taskId, new AbortController().signal),
    '回声',
  )
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(
        new URL(
          '../../../packages/plugin-harness/src/mcp-bridge.mjs',
          import.meta.url,
        ),
      ),
    ],
    {
      env: { ...process.env, CODER_CONFIG_DIR: root },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    },
  )

  context.after(async () => {
    child.kill()

    port.close()

    for (const task of pending.values()) {
      clearTimeout(task.timer)
    }

    await delay(150)

    assert.ok(root.startsWith(join(tmpdir(), 'coder-plugin-mcp-')))

    rmSync(root, { recursive: true, force: true })
  })
  let output = ''

  child.stdout.setEncoding('utf8')

  child.stdout.on('data', (chunk: string) => {
    output += chunk
    let end: number

    while ((end = output.indexOf('\n')) >= 0) {
      const value = JSON.parse(output.slice(0, end))

      output = output.slice(end + 1)

      if (value.method === 'notifications/tools/list_changed') {
        notifications++
      }
      const task = pending.get(value.id)

      if (task) {
        clearTimeout(task.timer)

        pending.delete(value.id)

        task.resolve(value)
      }
    }
  })
  let sequence = 0

  /** 将标准 JSON-RPC 请求交给真实桥进程。
   * @param method MCP 方法。
   * @param params 标准协议参数。
   */
  function request(method: string, params: object = {}) {
    const id = ++sequence

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)

        reject(new Error('MCP 响应超时'))
      }, 6000)

      pending.set(id, { resolve, reject, timer })

      child.stdin.write(
        JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n',
      )
    })
  }
  const initialized = await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  })

  assert.equal(
    (initialized.result as { serverInfo: { name: string } }).serverInfo.name,
    'coder-plugins',
  )

  child.stdin.write(
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) +
      '\n',
  )
  const tools = await request('tools/list')

  assert.match(JSON.stringify(tools), new RegExp('echo__echo'))
  const called = await request('tools/call', {
    name: 'echo__echo',
    arguments: { text: '实际输入' },
  })

  assert.match(JSON.stringify(called), new RegExp('实际输入'))

  assert.doesNotMatch(
    JSON.stringify(called),
    new RegExp('Bearer|ticket.key|mcp.json'),
  )

  await harness.request('enable', { pluginId: 'echo', enabled: false })

  for (let attempt = 0; attempt < 160 && notifications === 0; attempt++) {
    await delay(25)
  }

  assert.equal(notifications, 1)
  const failed = await request('tools/call', {
    name: 'echo__echo',
    arguments: { text: '停用后' },
  })

  assert.equal((failed.result as { isError: boolean }).isError, true)

  const standard = join(root, 'standard')

  mkdirSync(standard)

  writeFileSync(
    join(standard, 'plugin.json'),
    JSON.stringify({
      apiVersion: 1,
      id: 'standard',
      name: '标准结果',
      version: '1',
      entry: 'index.mjs',
      capabilities: [],
    }),
  )

  writeFileSync(
    join(standard, 'index.mjs'),
    `export function createPlugin() { return {
    toolResultFormat: 'mcp',
    concurrentTools: true,
    tools: ['image','wait'].map(name => ({ name, description: '标准结果', inputSchema: { type: 'object' } })),
    callTool: (name, _input, options) => name === 'wait' ? new Promise((_resolve,reject) => {
      options.signal.addEventListener('abort',()=>reject(new Error('cancelled at server')), {once:true});
    }) : ({ content: [{type:'image',data:'aW1hZ2U=',mimeType:'image/png'}], structuredContent:{ok:false}, isError:true }) }; }`,
  )

  await harness.request('install', { path: standard })

  await harness.request('enable', { pluginId: 'standard', enabled: true })

  const standardResult = await request('tools/call', {
    name: 'standard__image',
    arguments: {},
  })

  assert.deepEqual(standardResult.result, {
    content: [{ type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' }],
    structuredContent: { ok: false },
    isError: true,
  })

  const requestId = sequence + 1
  const waiting = request('tools/call', {
    name: 'standard__wait',
    arguments: {},
  })

  await delay(100)

  child.stdin.write(
    JSON.stringify({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId },
    }) + '\n',
  )

  assert.match(JSON.stringify(await waiting), new RegExp('cancelled at server'))
})
