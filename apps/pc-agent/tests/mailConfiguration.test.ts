import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { WebSocket } from 'ws'
import {
  MailConfiguration,
  mailEnvironment,
} from '../src/services/MailConfiguration'
import {
  smtpConfiguration,
  mailReminderRecipient,
} from '../src/services/SmtpMail'
import { BatteryMail } from '../src/services/BatteryMail'
import { TemperatureMail } from '../src/services/TemperatureMail'
import { normalizeWindowsBattery } from '../src/services/ComputerBattery'
import { normalizeWindowsTemperature } from '../src/services/ComputerTemperature'
import { ProviderGateway } from '../src/websocket/ProviderGateway'
import type { RemoteMessage } from '@coder/protocol/remote'

const input = {
  host: 'smtp.example.com',
  port: '465',
  user: 'sender@example.com',
  password: 'fixture-code',
  from: '',
  recipient: 'to@example.com',
  batteryReminderEnabled: true,
  temperatureReminderEnabled: true,
}

test('SMTP 原子保存私有文件、各 CLI 读取最新值，已有授权码不回显，留空保留', () => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-mail-'))
  const file = join(directory, 'smtp.env')
  const legacy = {
    SMTP_HOST: 'old.example.com',
    SMTP_USER: 'old@example.com',
    SMTP_PASS: 'old-code',
    SMTP_TO: 'old-recipient@example.com',
  }
  const mail = new MailConfiguration(legacy, file)
  const anotherCli = new MailConfiguration({ ...legacy }, file)

  assert.equal(mail.status().host, legacy.SMTP_HOST)
  const status = mail.save(input)

  assert.equal(status.configured, true)

  assert.equal(status.passwordConfigured, true)

  assert.equal(JSON.stringify(status).includes(input.password), false)

  assert.equal(legacy.SMTP_PASS, 'old-code')

  assert.equal(anotherCli.status().host, input.host)

  assert.equal(
    smtpConfiguration(mailEnvironment(legacy, file))?.pass,
    input.password,
  )

  mail.save({
    ...input,
    password: '',
    port: '587',
    recipient: '',
    batteryReminderEnabled: false,
    temperatureReminderEnabled: false,
  })

  assert.equal(parseEnv(readFileSync(file, 'utf8')).SMTP_PASS, input.password)

  assert.equal(anotherCli.status().port, '587')

  assert.equal(mailEnvironment(legacy, file).SMTP_TO, '')

  assert.equal(anotherCli.status().batteryReminderEnabled, false)

  assert.equal(anotherCli.status().temperatureReminderEnabled, false)

  assert.throws(
    () => mail.save({ ...input, user: 'other@example.com', password: '' }),
    new RegExp('重新填写'),
  )

  assert.throws(
    () => mail.save({ ...input, host: 'another.example.com', password: '' }),
    new RegExp('重新填写'),
  )
})

test('SMTP 拒绝空凭据、非法端口和环境注入，保存失败保留原配置', () => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-mail-invalid-'))
  const file = join(directory, 'smtp.env')
  const mail = new MailConfiguration({}, file)

  assert.throws(() => mail.save(null), new RegExp('格式无效'))

  assert.throws(
    () => mail.save({ ...input, password: '' }),
    new RegExp('授权码'),
  )

  assert.throws(
    () => mail.save({ ...input, batteryReminderEnabled: '0' }),
    new RegExp('选项格式无效'),
  )

  assert.throws(
    () => mail.save({ ...input, recipient: '' }),
    new RegExp('勾选电脑提醒'),
  )

  for (const port of ['0', '65536', '4.65', '1e3']) {
    assert.throws(() => mail.save({ ...input, port }), new RegExp('端口'))
  }

  for (const host of [
    'smtp://example.com',
    'example.com/path',
    'host\nAGENT_TOKEN=x',
  ]) {
    assert.throws(() => mail.save({ ...input, host }), new RegExp('服务器'))
  }

  assert.throws(
    () => mail.save({ ...input, password: 'code\nAGENT_TOKEN=x' }),
    new RegExp('授权码'),
  )

  assert.throws(
    () => mail.save({ ...input, recipient: 'a@example.com,b@example.com' }),
    new RegExp('收信邮箱'),
  )

  assert.throws(
    () => mail.save({ ...input, user: '"a"@example.com' }),
    new RegExp('引号'),
  )

  writeFileSync(join(directory, 'blocked'), 'not a directory')
  const blocked = new MailConfiguration(
    {},
    join(directory, 'blocked', 'smtp.env'),
  )

  assert.throws(() => blocked.save(input), new RegExp('无法保存'))

  assert.equal(blocked.status().configured, false)

  assert.equal(
    readFileSync(join(directory, 'blocked'), 'utf8'),
    'not a directory',
  )

  const invalidLegacy = new MailConfiguration(
    {
      SMTP_HOST: input.host,
      SMTP_USER: input.user,
      SMTP_PASS: 'invalid\ncode',
    },
    join(directory, 'legacy-smtp.env'),
  )

  assert.throws(
    () => invalidLegacy.save({ ...input, password: '' }),
    new RegExp('授权码不能包含'),
  )
})

test('电脑邮件两项独立持久化且即时生效，关闭时不消耗提醒，旧客户端保存保留选项', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-mail-reminders-'))
  const file = join(directory, 'smtp.env')
  const mail = new MailConfiguration({}, file)
  const sent: string[] = []
  const battery = new BatteryMail(
    async () => {
      sent.push('battery')
    },
    () => mailReminderRecipient('battery', mailEnvironment({}, file)),
  )
  const temperature = new TemperatureMail(
    async () => {
      sent.push('temperature')
    },
    () => mailReminderRecipient('temperature', mailEnvironment({}, file)),
  )
  const low = normalizeWindowsBattery({ percent: 10, flags: 0, ac: 0 })
  const hot = normalizeWindowsTemperature([
    { source: 'acpi', id: 'TZ01', name: 'TZ01', parent: '', value: 3532 },
  ])

  mail.save({
    ...input,
    batteryReminderEnabled: false,
    temperatureReminderEnabled: false,
  })

  await battery.observe(low)

  await temperature.observe(hot)

  assert.deepEqual(sent, [])

  mail.save({ ...input, temperatureReminderEnabled: false })

  await battery.observe(low)

  await temperature.observe(hot)

  assert.deepEqual(sent, ['battery'])

  mail.save({ ...input, batteryReminderEnabled: false })

  await battery.observe(
    normalizeWindowsBattery({ percent: 99, flags: 8, ac: 1 }),
  )

  await temperature.observe(hot)

  assert.deepEqual(sent, ['battery', 'temperature'])

  const legacyInput: Partial<typeof input> = { ...input }

  delete legacyInput.batteryReminderEnabled

  delete legacyInput.temperatureReminderEnabled

  mail.save(legacyInput)

  assert.equal(mail.status().batteryReminderEnabled, false)

  assert.equal(mail.status().temperatureReminderEnabled, true)

  assert.equal(
    parseEnv(readFileSync(file, 'utf8')).SMTP_BATTERY_REMINDER_ENABLED,
    '0',
  )

  assert.equal(smtpConfiguration(mailEnvironment({}, file))?.user, input.user)

  const legacy = new MailConfiguration(
    { SMTP_TO: 'legacy@example.com' },
    join(directory, 'not-created.env'),
  )

  assert.equal(legacy.status().batteryReminderEnabled, true)

  assert.equal(legacy.status().temperatureReminderEnabled, true)
})

/** 发起测试网关请求，不访问任何真实 SMTP 服务器。
 * @param socket 当前测试连接。
 * @param action 待验证的配置或认证动作。
 * @param payload 测试专用表单数据。
 */
async function request(
  socket: WebSocket,
  action: string,
  payload: unknown = {},
) {
  const requestId = action + '-' + randomUUID()
  const response = new Promise<RemoteMessage>((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off('message', receive)

      reject(new Error('配置请求响应超时：' + action))
    }, 3000)

    /** 只接收与请求标识匹配的响应。
     * @param data 网关返回的 JSON 消息。
     */
    function receive(data: Buffer) {
      const message = JSON.parse(data.toString()) as RemoteMessage

      if (message.type !== 'response' || message.requestId !== requestId) {
        return
      }

      clearTimeout(timeout)

      socket.off('message', receive)

      resolve(message)
    }

    socket.on('message', receive)
  })

  socket.send(
    JSON.stringify({
      version: 1,
      type: 'request',
      requestId,
      action,
      payload,
    }),
  )

  return response
}

test('Kimi SMTP 配置无需项目或运行中的 CLI，认证前不能保存且响应不含授权码', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-mail-gateway-'))
  const mail = new MailConfiguration({}, join(directory, 'smtp.env'))
  const gateway = new ProviderGateway(
    0,
    'fixture-token',
    'grok',
    {},
    undefined,
    undefined,
    undefined,
    mail,
  )

  gateway.listen((message, client) => {
    if (message.action === 'mail.configuration') {
      gateway.broadcast('notification.email', { status: 'failed' })
    }

    return gateway.handle(message, client, async () => {
      throw new Error('不应进入 CLI 运行时')
    })
  })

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
    (await request(untrusted, 'mail.configure', input)).error?.message || '',
    new RegExp('先输入连接口令'),
  )

  assert.equal(mail.status().configured, false)

  assert.equal(
    (await request(trusted, 'device.auth', { token: 'fixture-token' })).error,
    undefined,
  )
  const result = await request(trusted, 'mail.configure', input)

  assert.equal(result.error, undefined)

  assert.equal(JSON.stringify(result).includes(input.password), false)

  assert.deepEqual(
    (await request(trusted, 'mail.configuration')).payload,
    mail.status(),
  )
})
