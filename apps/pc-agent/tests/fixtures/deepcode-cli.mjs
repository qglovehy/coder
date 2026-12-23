import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const args = process.argv.slice(2)

if (args.includes('--version')) {
  console.log('0.4.3')

  process.exit(0)
}

if (!args.includes('--exec') || !args.includes('--prompt')) {
  throw new Error('Expected real Deep Code exec arguments')
}
let prompt = ''

for await (const chunk of process.stdin) {
  prompt += chunk
}

if (process.env.DEEPCODE_TEST_PROMPT_LOG) {
  appendFileSync(
    process.env.DEEPCODE_TEST_PROMPT_LOG,
    JSON.stringify({ prompt }) + '\n',
  )
}

const directory = join(homedir(), '.deepcode/projects/fixture')

mkdirSync(directory, { recursive: true })
const indexFile = join(directory, 'sessions-index.json')
const index = existsSync(indexFile)
  ? JSON.parse(readFileSync(indexFile, 'utf8'))
  : { entries: [] }
const resume = args[args.indexOf('--resume') + 1]

if (args.includes('--resume') && index.entries[0]?.id !== resume) {
  throw new Error('Resume must preserve the exact native session')
}
const entry = index.entries[0] || { id: randomUUID(), activeTokens: 32 }
const model = process.env.DEEPCODE_MODEL || 'deepseek-flash'

entry.usagePerModel = {
  ...entry.usagePerModel,
  [model]: {
    total_reqs: (entry.usagePerModel?.[model]?.total_reqs || 0) + 1,
    prompt_tokens: 1000,
    completion_tokens: 200,
    prompt_cache_hit_tokens: 400,
    prompt_cache_miss_tokens: 600,
    completion_tokens_details: { reasoning_tokens: 80 },
  },
}

appendFileSync(
  join(homedir(), '.deepcode/fixture-invocations.jsonl'),
  JSON.stringify({
    model,
    effort: process.env.DEEPCODE_REASONING_EFFORT || '',
    thinking: process.env.DEEPCODE_THINKING_ENABLED || '',
    resume: args.includes('--resume') ? resume : null,
  }) + '\n',
)

index.entries = [entry]

writeFileSync(indexFile, JSON.stringify(index))
const messages = join(directory, entry.id + '.jsonl')

appendFileSync(
  messages,
  JSON.stringify({ id: randomUUID(), role: 'user', content: prompt }) + '\n',
)

if (prompt.includes('WAIT')) {
  await new Promise((resolve) => setTimeout(resolve, 30000))
}

if (prompt.includes('FAIL')) {
  console.error(
    'Execution requires user input, which is unavailable in --exec mode.',
  )

  process.exit(1)
}

if (prompt.includes('COMPACT')) {
  appendFileSync(
    messages,
    JSON.stringify({
      id: randomUUID(),
      role: 'system',
      content: 'summary',
      meta: { isSummary: true },
    }) + '\n',
  )

  entry.activeTokens = 8

  writeFileSync(indexFile, JSON.stringify(index))
}
const content =
  'Deep Code reply: ' + (args.includes('--resume') ? 'resumed' : 'created')

if (process.env.DEEPCODE_TEST_COMPUTER_IMAGE) {
  appendFileSync(
    messages,
    JSON.stringify({
      id: randomUUID(),
      role: 'tool',
      content: JSON.stringify({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              computerOperation: {
                id: randomUUID(),
                action: 'screenshot',
                completedAt: new Date().toISOString(),
              },
            }),
          },
          {
            type: 'image',
            data: process.env.DEEPCODE_TEST_COMPUTER_IMAGE,
            mimeType: 'image/png',
          },
        ],
      }),
      meta: {
        function: {
          name: 'mcp__coder_computer__computer',
          arguments: '{"action":"screenshot"}',
        },
      },
    }) + '\n',
  )
}

appendFileSync(
  messages,
  JSON.stringify({
    id: randomUUID(),
    role: 'assistant',
    content,
    messageParams: { reasoning_content: 'Native reasoning' },
  }) + '\n',
)

console.log(content)
