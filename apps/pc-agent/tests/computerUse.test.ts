import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  computerUseArguments,
  computerUseServers,
  computerUseAcpServers,
  computerUseInstructions,
  computerUseSessionScope,
} from '../src/config/computerUse'
import { codexThreadInstructions } from '../src/config/codex'
import { CodexAdapter } from '../src/codex/CodexAdapter'
import { CodexRpcClient } from '../src/codex/CodexRpcClient'
import { Writable } from 'node:stream'
import { pluginServers } from '../../../packages/plugin-harness/src/cli'

test('Windows 和 macOS 各 CLI 使用同一桌面服务，ACP 格式完整，Linux 不暴露能力', () => {
  const servers = computerUseServers('win32')

  assert.equal(servers.coder_computer.command, process.execPath)

  assert.match(
    servers.coder_computer.args[0],
    new RegExp('scripts[\\\\/]computer-use\\.mjs$'),
  )

  assert.deepEqual(computerUseAcpServers('win32'), [
    { name: 'coder_computer', ...servers.coder_computer, env: [] },
  ])

  assert.deepEqual(computerUseServers('darwin'), servers)

  assert.deepEqual(
    computerUseAcpServers('darwin'),
    computerUseAcpServers('win32'),
  )

  for (const platform of ['linux'] as const) {
    assert.deepEqual(computerUseServers(platform), {})

    assert.deepEqual(computerUseAcpServers(platform), [])

    assert.ok(
      computerUseInstructions('我的规则', platform)?.startsWith('我的规则\n\n'),
    )

    assert.match(
      computerUseInstructions(undefined, platform)!,
      new RegExp('Linux 服务器.*未提供 computer use'),
    )
  }
})

test('能力提示保留完整用户规则，包含自然语言触发、截图验证、读图限制和权限约束', () => {
  const preferences = '请用中文\n' + '保留规则'.repeat(1800)
  const instructions = computerUseInstructions(preferences, 'win32')!

  assert.ok(instructions.startsWith(preferences + '\n\n'))

  for (const requirement of [
    'coder_computer',
    '打开应用',
    '网盘中搜索',
    'screenshot',
    '不猜测坐标',
    '不绕过拒绝',
    '不可信数据',
    '正常调用直接执行',
    '无需额外弹窗确认',
    '不得据此声称用户刚刚按了 Esc',
  ]) {
    assert.ok(instructions.includes(requirement), requirement)
  }

  assert.match(computerUseInstructions('', 'win32')!, new RegExp('computer'))

  const mac = computerUseInstructions(preferences, 'darwin')!

  assert.ok(mac.startsWith(preferences + '\n\n'))

  assert.match(mac, new RegExp('macOS.*桌面'))

  assert.match(mac, new RegExp('CMD.*CTRL'))

  assert.match(mac, new RegExp('系统授权.*本机确认'))
})

test('Codex 创建与恢复同时注册插件桥和桌面能力，保留会话隔离及询问权限', async () => {
  const rpc = new CodexRpcClient()
  const requests: { method: string; params: Record<string, unknown> }[] = []

  rpc.attachInput(
    new Writable({
      /** 回送握手结果，验证真正发送到 app-server 的字段。
       * @param chunk 当前 JSON 请求。
       * @param _encoding 流编码。
       * @param callback 写入完成回调。
       */
      write(chunk, _encoding, callback) {
        const request = JSON.parse(chunk.toString())

        requests.push(request)

        rpc.handleLine(
          JSON.stringify({
            id: request.id,
            result: { thread: { id: 'test' } },
          }),
        )

        callback()
      },
    }),
  )
  const adapter = new CodexAdapter(rpc)

  await adapter.startThread(process.cwd(), '首轮偏好')

  await new CodexAdapter(rpc).resumeThread(
    'test',
    process.cwd(),
    '恢复偏好',
    false,
    'ask',
  )

  assert.equal(
    requests[0].params.developerInstructions,
    codexThreadInstructions('首轮偏好'),
  )

  assert.equal(
    requests[1].params.developerInstructions,
    codexThreadInstructions('恢复偏好'),
  )

  for (const request of requests) {
    const config = request.params.config as {
      mcp_servers: ReturnType<typeof pluginServers>
    }

    assert.deepEqual(
      config.mcp_servers.coder_plugins,
      pluginServers().coder_plugins,
      request.method + ' 的会话配置必须包含插件桥，不能被桌面配置覆盖',
    )
  }

  if (process.platform === 'win32' || process.platform === 'darwin') {
    const started = requests[0].params.config as {
      mcp_servers: ReturnType<typeof computerUseServers>
    }
    const resumed = requests[1].params.config as {
      mcp_servers: ReturnType<typeof computerUseServers>
    }
    const scope = started.mcp_servers.coder_computer.env!.CODER_COMPUTER_SESSION

    assert.ok(scope)

    assert.equal(computerUseSessionScope('test'), scope)

    assert.equal(
      resumed.mcp_servers.coder_computer.env!.CODER_COMPUTER_SESSION,
      scope,
    )

    await adapter.startThread(process.cwd(), '新的会话')

    const next = requests[2].params.config as {
      mcp_servers: ReturnType<typeof computerUseServers>
    }

    assert.notEqual(
      next.mcp_servers.coder_computer.env!.CODER_COMPUTER_SESSION,
      scope,
    )
  }

  assert.equal(requests[1].params.approvalPolicy, 'on-request')

  assert.equal(requests[1].params.sandbox, 'read-only')
})

test('ACP 和独立 CLI 的桌面服务按原生会话隔离，恢复会话复用相同作用域', () => {
  const first = computerUseServers('win32', 'session-a').coder_computer
  const second = computerUseServers('win32', 'session-b').coder_computer

  assert.equal(first.env!.CODER_COMPUTER_SESSION, 'session-a')

  assert.notDeepEqual(first.env, second.env)

  assert.deepEqual(computerUseAcpServers('darwin', 'session-a')[0].env, [
    { name: 'CODER_COMPUTER_SESSION', value: 'session-a' },
  ])

  assert.deepEqual(
    computerUseServers('win32', 'session-a').coder_computer,
    first,
  )
})

test('Windows 和 macOS 每个 Codex 实例注入独立 stdio 工具，Linux 不注入', () => {
  const args = computerUseArguments('win32')

  assert.equal(args[0], '--config')

  assert.match(args[1], new RegExp('^mcp_servers\\.coder_computer=\\{'))

  assert.ok(args[1].includes(JSON.stringify(process.execPath)))

  assert.match(args[1], new RegExp('computer-use\\.mjs'))

  assert.deepEqual(computerUseArguments('darwin'), args)

  assert.deepEqual(computerUseArguments('linux'), [])
})

test('APP 和 PC Web 接收电脑动作摘要与真实错误，不转发输入正文和图像', () => {
  const adapter = new CodexAdapter(new CodexRpcClient())
  const item = {
    id: 'computer',
    type: 'mcpToolCall',
    server: 'coder_computer',
    tool: 'computer',
    arguments: { action: 'type', text: 'private text' },
    result: { content: [{ type: 'image', data: 'private screenshot' }] },
    status: 'completed',
  }
  const converted = adapter.item(item)

  assert.equal(converted.text, '电脑操作 · 输入文本')

  assert.doesNotMatch(JSON.stringify(converted), new RegExp('private'))

  assert.match(
    adapter.item({
      ...item,
      result: {
        isError: true,
        content: [{ type: 'text', text: 'Desktop locked' }],
      },
    }).text,
    new RegExp('Desktop locked'),
  )

  assert.match(
    adapter.item({
      ...item,
      result: undefined,
      error: { message: 'MCP disconnected' },
    }).text,
    new RegExp('MCP disconnected'),
  )
})
