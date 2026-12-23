import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { readAssistantDraft } from './assistant-draft.mjs'
import { assistantPackage, verifyAssistantSample } from './assistant-tools.mjs'

const directory = process.argv[2]
const server = new Server(
  { name: 'coder-draft', version: '1.0.0' },
  { capabilities: { tools: {} } },
)

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'verify_sample',
      description:
        '试跑工作目录的 tool.json 并返回样本校验结果。可在修正后重跑。',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
  ],
}))

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  try {
    if (
      params.name !== 'verify_sample' ||
      Object.keys(params.arguments ?? {}).length
    ) {
      throw new Error('只支持试跑当前工作目录的样本')
    }
    const { definition, sample } = JSON.parse(
      await readAssistantDraft(directory),
    )

    await verifyAssistantSample(assistantPackage(definition), sample, true)

    return { content: [{ type: 'text', text: '离线样本通过' }] }
  } catch (error) {
    return {
      isError: true,
      content: [{ type: 'text', text: error.message }],
    }
  }
})

await server.connect(new StdioServerTransport())
