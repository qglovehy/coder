import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { setTimeout as delay } from 'node:timers/promises'

const server = new Server(
  { name: 'test-stdio', version: '1' },
  { capabilities: { tools: { listChanged: true } } },
)
let extra = false

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'echo.with.dot',
      description: 'stdio echo',
      inputSchema: { type: 'object' },
    },
    ...(extra
      ? [
          {
            name: 'new-tool',
            description: 'dynamic tool',
            inputSchema: { type: 'object' },
          },
        ]
      : []),
  ],
}))

server.setRequestHandler(CallToolRequestSchema, async (request, context) => {
  if (request.params.arguments?.query === 'production bugs') {
    return { content: [{ type: 'text', text: 'BUG-42 登录失败' }] }
  }

  if (request.params.arguments?.wait) {
    await delay(Number(request.params.arguments.wait), undefined, {
      signal: context.signal,
    })
  }

  if (request.params.arguments?.change) {
    extra = true

    await server.notification({ method: 'notifications/tools/list_changed' })
  }

  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          args: request.params.arguments,
          env: process.env.MCP_TEST_VALUE,
          cwd: process.cwd(),
          pid: process.pid,
        }),
      },
    ],
  }
})

await server.connect(new StdioServerTransport())
