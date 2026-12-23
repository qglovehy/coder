import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { loadAgentEnvironment } from '../src/config/loader'

test('电脑本地配置支持中文注释和引号，终端变量优先，缺失文件保持原环境', (context) => {
  const filename = join(tmpdir(), 'coder-env-' + randomUUID() + '.env')
  const names = ['RELAY_SECRET', 'AGENT_TOKEN'] as const
  const previous = Object.fromEntries(
    names.map((name) => [name, process.env[name]]),
  )

  writeFileSync(
    filename,
    '# 电脑本地密钥配置\nRELAY_SECRET="local-test-secret"\nAGENT_TOKEN=local-phone-token\n',
    'utf8',
  )

  context.after(() => {
    for (const name of names) {
      if (previous[name] === undefined) {
        delete process.env[name]
      } else {
        process.env[name] = previous[name]
      }
    }

    unlinkSync(filename)
  })

  delete process.env.RELAY_SECRET

  delete process.env.AGENT_TOKEN

  loadAgentEnvironment(filename + '.missing')

  assert.equal(process.env.RELAY_SECRET, undefined)

  process.env.AGENT_TOKEN = 'terminal-phone-token'

  loadAgentEnvironment(pathToFileURL(filename))

  assert.equal(process.env.RELAY_SECRET, 'local-test-secret')

  assert.equal(process.env.AGENT_TOKEN, 'terminal-phone-token')
})
