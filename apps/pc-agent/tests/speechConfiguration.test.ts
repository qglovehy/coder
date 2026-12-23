import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { WebSocket } from 'ws'
import { SpeechConfiguration } from '../src/services/SpeechConfiguration'
import { ProviderGateway } from '../src/websocket/ProviderGateway'
import type { RemoteMessage } from '@coder/protocol/remote'

test('语音配置原子保存固定字段、保留其他配置，状态不泄露凭据，空值保留已有密钥', () => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-speech-config-'))
  const file = join(directory, 'agent.env')
  const environment: NodeJS.ProcessEnv = {}
  const restartEnvironment: NodeJS.ProcessEnv = {}

  writeFileSync(
    file,
    '# fixture configuration\nAGENT_TOKEN=fixture-token\nTENCENT_ASR_APP_ID=old\nTENCENT_ASR_APP_ID=duplicate\n',
  )
  const speech = new SpeechConfiguration(environment, file, (values) =>
    Object.assign(restartEnvironment, values),
  )
  const input = {
    appId: '123456',
    secretId: 'fixture-id',
    secretKey: 'fixture-key',
  }
  const status = speech.save(input)

  assert.equal(status.configured, true)

  assert.equal(status.appId, input.appId)

  assert.equal(JSON.stringify(status).includes(input.secretId), false)

  assert.equal(JSON.stringify(status).includes(input.secretKey), false)
  const saved = parseEnv(readFileSync(file, 'utf8'))

  assert.equal(saved.AGENT_TOKEN, 'fixture-token')

  assert.equal(saved.TENCENT_ASR_APP_ID, input.appId)

  assert.equal(saved.TENCENT_ASR_SECRET_KEY, input.secretKey)

  assert.equal(restartEnvironment.TENCENT_ASR_SECRET_KEY, input.secretKey)

  assert.ok(readFileSync(file, 'utf8').includes('# fixture configuration'))

  speech.save({ appId: '654321', secretId: '', secretKey: '' })

  assert.equal(environment.TENCENT_ASR_SECRET_ID, input.secretId)

  assert.equal(environment.TENCENT_ASR_SECRET_KEY, input.secretKey)

  assert.ok(
    speech
      .session()
      .url.startsWith('wss://asr.cloud.tencent.com/asr/v2/654321?'),
  )

  assert.equal(speech.session().url.includes(input.secretKey), false)
})

test('未配置时拒绝空凭据和非法格式，写入失败不改变运行凭据或重启环境', () => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-speech-failure-'))
  const environment: NodeJS.ProcessEnv = {}
  const speech = new SpeechConfiguration(
    environment,
    join(directory, 'agent.env'),
  )

  assert.throws(() => speech.save(null), new RegExp('格式无效'))

  assert.throws(
    () => speech.save({ appId: '123', secretId: '', secretKey: '' }),
    new RegExp('请输入 SecretId'),
  )

  assert.throws(
    () => speech.save({ appId: 'invalid', secretId: 'id', secretKey: 'key' }),
    new RegExp('AppID'),
  )

  assert.throws(
    () =>
      speech.save({
        appId: '123',
        secretId: 'id',
        secretKey: 'secret\nAGENT_TOKEN=other',
      }),
    new RegExp('不能包含'),
  )

  assert.equal(speech.status().configured, false)
  const blockedFile = join(directory, 'directory-instead-of-file')

  mkdirSync(blockedFile)
  const before = {
    TENCENT_ASR_APP_ID: '123',
    TENCENT_ASR_SECRET_ID: 'old-id',
    TENCENT_ASR_SECRET_KEY: 'old-key',
  }
  let applied = false
  const blocked = new SpeechConfiguration(before, blockedFile, () => {
    applied = true
  })

  assert.throws(
    () =>
      blocked.save({ appId: '456', secretId: 'new-id', secretKey: 'new-key' }),
    new RegExp('无法保存电脑语音配置'),
  )

  assert.equal(before.TENCENT_ASR_SECRET_KEY, 'old-key')

  assert.equal(applied, false)
})

/** 读取本测试网关的一次响应，不启动真实 CLI 或调用腾讯云。
 * @param socket 当前测试 WebSocket。
 * @param action 需要验证认证或配置行为的操作。
 * @param payload 测试专用配置或连接口令。
 */
async function request(
  socket: WebSocket,
  action: string,
  payload: unknown = {},
) {
  const response = once(socket, 'message')

  socket.send(
    JSON.stringify({
      version: 1,
      type: 'request',
      requestId: action,
      action,
      payload,
    }),
  )

  return JSON.parse((await response)[0].toString()) as RemoteMessage
}

test('语音配置必须认证；Kimi 入口复用保存后的配置，签名仍有频率限制', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-speech-gateway-'))
  const speech = new SpeechConfiguration({}, join(directory, 'agent.env'))
  const gateway = new ProviderGateway(
    0,
    'speech-fixture-token',
    'grok',
    {},
    undefined,
    undefined,
    speech,
  )

  gateway.listen((message, client) =>
    gateway.handle(message, client, async () => {
      throw new Error('语音配置和签名不应转发给 CLI')
    }),
  )

  await gateway.ready()
  const untrusted = new WebSocket('ws://127.0.0.1:' + gateway.port)
  const trusted = new WebSocket('ws://127.0.0.1:' + gateway.port)

  context.after(() => {
    untrusted.terminate()

    trusted.terminate()

    gateway.close()
  })

  await Promise.all([once(untrusted, 'open'), once(trusted, 'open')])

  assert.match(
    (await request(untrusted, 'speech.configure', {})).error?.message || '',
    new RegExp('先输入连接口令'),
  )

  assert.equal(speech.status().configured, false)

  assert.equal(
    (await request(trusted, 'device.auth', { token: 'speech-fixture-token' }))
      .error,
    undefined,
  )
  const saved = await request(trusted, 'speech.configure', {
    appId: '123',
    secretId: 'fixture-id',
    secretKey: 'fixture-key',
  })

  assert.equal(saved.error, undefined)

  assert.deepEqual(saved.payload, {
    configured: true,
    appId: '123',
    secretIdConfigured: true,
    secretKeyConfigured: true,
  })

  assert.equal(
    (await request(trusted, 'speech.configuration')).error,
    undefined,
  )
  const session = await request(trusted, 'speech.session')

  assert.equal(session.error, undefined)

  assert.ok((session.payload as { url: string }).url.includes('/123?'))

  assert.match(
    (await request(trusted, 'speech.session')).error?.message || '',
    new RegExp('过于频繁'),
  )
})
