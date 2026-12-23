import assert from 'node:assert/strict'
import test from 'node:test'
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { grokBinary, grokConfiguration } from '../src/grok/config'
import { grokDriver } from '../src/grok/driver'
import { GrokAuthentication } from '../src/grok/GrokAuthentication'
import { AcpAdapter } from '../src/acp/AcpAdapter'
import { AcpSessions } from '../src/acp/AcpSessions'
import { managedCliServices } from '../src/services/ManagedCliServices'
import { cliAuthorizationUrl } from '@coder/protocol/cliAuthentication'
import type { RemoteTurn } from '@coder/protocol/remote'
import { CliUpdates } from '../src/services/CliUpdates'
import { ProviderGateway } from '../src/websocket/ProviderGateway'

test('主网关只公布已安装的 Claude 和 Grok，安装后目录立即更新', async (context) => {
  const installed = new Set<string>()

  context.mock.method(CliUpdates.prototype, 'hasProgram', (provider: string) =>
    installed.has(provider),
  )

  const gateway = new ProviderGateway(0, 'test-token', 'codex', {
    codex2: 'ws://127.0.0.1:18793',
    codex3: 'ws://127.0.0.1:18794',
    deepseek: 'ws://127.0.0.1:18789',
    grok: 'ws://127.0.0.1:18795',
    claude: 'ws://127.0.0.1:18789',
  })

  context.after(() => gateway.close())

  await gateway.ready()

  assert.deepEqual(gateway.providers, ['codex', 'codex2', 'codex3'])

  installed.add('grok')

  installed.add('claude')

  installed.add('deepseek')

  assert.deepEqual(gateway.providers, [
    'codex',
    'codex2',
    'codex3',
    'grok',
    'deepseek',
    'claude',
  ])
})

test('Grok 安装检测、目录隔离与内部端口校验', (context) => {
  const root = mkdtempSync(join(tmpdir(), 'grok-config-'))

  context.after(() => rmSync(root, { recursive: true, force: true }))
  const environment = {
    CODER_CONFIG_DIR: root,
    GROK_BIN: process.execPath,
    GROK_AUTH_PATH: 'external-account',
  }
  const configuration = grokConfiguration(environment, 'shared-token')

  assert.equal(configuration.token, 'shared-token')

  assert.equal(
    configuration.environment.GROK_AUTH_PATH,
    join(configuration.cliDirectory, '.grok', 'auth.json'),
  )

  assert.throws(
    () => grokBinary({ GROK_BIN: join(root, 'missing') }),
    new RegExp('未找到 Grok'),
  )

  assert.throws(
    () =>
      grokConfiguration(
        { ...environment, GROK_AGENT_HOME: configuration.cliDirectory },
        'token',
      ),
    new RegExp('独立'),
  )

  assert.throws(
    () => grokConfiguration({ ...environment, GROK_AGENT_PORT: '0' }, 'token'),
    new RegExp('端口'),
  )
  const managed = managedCliServices(environment, 'shared-token', 8787)

  assert.equal(managed.upstreams.grok, 'ws://127.0.0.1:18795')

  assert.throws(
    () =>
      managedCliServices(
        { ...environment, GROK_MANAGED_PORT: '18794' },
        'token',
        8787,
      ),
    new RegExp('独立'),
  )
})

test('Grok 官方授权域名校验拒绝伪造地址', () => {
  assert.equal(
    cliAuthorizationUrl('grok', 'https://auth.x.ai/device'),
    'https://auth.x.ai/device',
  )

  for (const url of [
    'https://auth.x.ai.evil.com/device',
    'http://auth.x.ai/device',
    'https://evil.com',
  ]) {
    assert.throws(() => cliAuthorizationUrl('grok', url), new RegExp('无效'))
  }
})

test('Grok 设备授权合并重复点击，握手确认后登录，退出保留历史', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'grok-auth-'))
  const configuration = {
    ...grokConfiguration({ CODER_CONFIG_DIR: root }, 'test', false),
    binary: process.execPath,
    binaryArgs: [
      fileURLToPath(new URL('./fixtures/grok-login.mjs', import.meta.url)),
    ],
  }

  configuration.environment.GROK_TEST_HOME = configuration.cliDirectory
  let verified = 0
  const authentication = new GrokAuthentication(configuration, async () => {
    verified++
  })

  context.after(() => {
    authentication.close()

    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 50,
    })
  })

  assert.equal((await authentication.read()).state, 'required')
  const first = authentication.login()

  assert.equal(first, authentication.login())
  const pending = await first

  assert.equal(pending.state, 'pending')

  assert.equal(pending.userCode, 'ABCD-EFGH')

  assert.equal(pending.authorizationUrl, 'https://auth.x.ai/device')

  assert.equal(JSON.stringify(pending).includes('test-secret'), false)

  for (
    let attempt = 0;
    attempt < 100 && (await authentication.read()).state === 'pending';
    attempt++
  ) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  assert.equal((await authentication.read()).state, 'authenticated')

  assert.equal(verified, 1)
  const history = join(configuration.cliDirectory, '.grok', 'history.txt')

  writeFileSync(history, 'keep')

  assert.equal((await authentication.logout()).state, 'required')

  assert.equal(readFileSync(history, 'utf8'), 'keep')
})

test('Grok 不把损坏凭据或握手失败当成已登录', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'grok-invalid-auth-'))
  const configuration = grokConfiguration(
    { CODER_CONFIG_DIR: root, GROK_BIN: process.execPath },
    'token',
  )
  const authentication = new GrokAuthentication(configuration, async () => {
    throw new Error('auth failed')
  })

  context.after(() => rmSync(root, { recursive: true, force: true }))

  mkdirSync(join(configuration.cliDirectory, '.grok'), { recursive: true })

  writeFileSync(join(configuration.cliDirectory, '.grok/auth.json'), 'invalid')

  assert.equal((await authentication.read()).state, 'unavailable')

  writeFileSync(
    join(configuration.cliDirectory, '.grok/auth.json'),
    JSON.stringify({ account: { key: 'test' } }),
  )

  assert.equal((await authentication.read()).state, 'unavailable')
})

test('Grok ACP 获取模型、流式回复并在重启适配器后恢复原会话', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'grok-acp-'))
  const configuration = {
    ...grokConfiguration({ CODER_CONFIG_DIR: root }, 'test', false),
    binary: process.execPath,
    binaryArgs: [
      fileURLToPath(new URL('./fixtures/grok-cli.mjs', import.meta.url)),
    ],
  }

  mkdirSync(configuration.cliDirectory, { recursive: true })

  configuration.environment.GROK_TEST_LOG = join(root, 'frames.jsonl')

  configuration.environment.GROK_TEST_STORE = join(root, 'native')
  const sessions = new AcpSessions(join(root, 'sessions'), 'Grok')
  const adapters = [new AcpAdapter(configuration, sessions, grokDriver)]

  context.after(async () => {
    for (const adapter of adapters) {
      adapter.close()
    }

    await Promise.all(adapters.map((adapter) => adapter.waitForExit()))

    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 50,
    })
  })

  await adapters[0].initialize()

  assert.equal(adapters[0].listModels()[0].id, 'grok-main')
  const session = sessions.create('project', root, '')

  for (let index = 0; index < 2; index++) {
    const adapter =
      index === 0
        ? adapters[0]
        : new AcpAdapter(configuration, sessions, grokDriver)

    if (index) {
      adapters.push(adapter)
    }
    const completed = new Promise<RemoteTurn>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Grok 回复超时')), 5000)

      adapter.on('event', (action, payload) => {
        if (action === 'turn.completed') {
          clearTimeout(timer)

          resolve(payload.turn)
        }
      })
    })

    adapter.start(session, 'hello', [])
    const turn = await completed

    assert.equal(turn.status, 'completed')

    assert.ok(
      turn.items.some((item) => item.type === 'agentMessage' && item.text),
    )

    adapter.close()

    await adapter.waitForExit()
  }

  assert.match(
    readFileSync(join(root, 'frames.jsonl'), 'utf8'),
    new RegExp('session\\/load'),
  )

  assert.match(
    readFileSync(join(root, 'frames.jsonl'), 'utf8'),
    new RegExp('--no-auto-update'),
  )
})
