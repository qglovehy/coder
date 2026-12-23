import { after } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { activityLogs } from '../src/services/ActivityLogs'
import { configureSoulMemory } from '../src/services/SoulMemory'

// 每个测试进程使用独立配置，避免继承开发机接入、SMTP 和托管子进程身份。
for (const name of Object.keys(process.env)) {
  if (
    new RegExp(
      '^(?:AGENT_|CODER_|CODEX_|DEEPCODE_|CLAUDE_|GROK_|XAI_|KIMI_|GEMINI_|SMTP_|ANTHROPIC_|OPENAI_|GOOGLE_(?:API_|GEMINI_|GENAI_)|RELAY_)',
      'i',
    ).test(name)
  ) {
    delete process.env[name]
  }
}

const root = mkdtempSync(join(tmpdir(), 'coder-agent-test-config-'))

process.env.CODER_CONFIG_DIR = root

// 常规夹具保持原生提示词和纯会话记录；记忆测试显式开启存储。
configureSoulMemory(false)

// 普通夹具使用托管子进程身份，主入口启动测试显式传入 0。
process.env.AGENT_MANAGED_CHILD = '1'

after(async () => {
  await activityLogs().dispose()

  assert.equal(dirname(resolve(root)), resolve(tmpdir()))

  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})
