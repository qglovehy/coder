import assert from 'node:assert/strict'
import test from 'node:test'
import { BatteryMail } from '../src/services/BatteryMail'
import { normalizeWindowsBattery } from '../src/services/ComputerBattery'

test('电量邮件不依赖手机客户端，每个插电或拔电提醒周期只发送一次', async () => {
  const sent: { subject: string; to: string }[] = []
  const mail = new BatteryMail(
    async (content) => {
      sent.push(content)
    },
    () => 'test@example.com',
  )

  await mail.observe(normalizeWindowsBattery({ percent: 20, flags: 0, ac: 0 }))

  await mail.observe(normalizeWindowsBattery({ percent: 19, flags: 0, ac: 0 }))

  await mail.observe(normalizeWindowsBattery({ percent: 19, flags: 8, ac: 1 }))

  await mail.observe(normalizeWindowsBattery({ percent: 19, flags: 0, ac: 0 }))

  await mail.observe(normalizeWindowsBattery({ percent: 95, flags: 8, ac: 1 }))

  await mail.observe(normalizeWindowsBattery({ percent: 99, flags: 8, ac: 1 }))

  await mail.observe(normalizeWindowsBattery({ percent: 99, flags: 0, ac: 0 }))

  await mail.observe(normalizeWindowsBattery({ percent: 95, flags: 8, ac: 1 }))

  assert.equal(sent.length, 4)

  assert.match(sent[0].subject, new RegExp('插电'))

  assert.match(sent[2].subject, new RegExp('拔电'))

  assert.ok(sent.every((item) => item.to === 'test@example.com'))
})

test('无效邮箱不消耗提醒，发信并发去重，失败后下次采样重试', async () => {
  let recipient = ''
  let calls = 0
  let fail!: (error: Error) => void
  const mail = new BatteryMail(
    () => {
      calls++

      return calls === 1
        ? new Promise((_, reject) => {
            fail = reject
          })
        : Promise.resolve()
    },
    () => recipient,
  )
  const low = normalizeWindowsBattery({ percent: 10, flags: 0, ac: 0 })

  await mail.observe(low)

  recipient = 'test@example.com'
  const first = mail.observe(low)
  const rejected = assert.rejects(first, new RegExp('SMTP'))

  await mail.observe(low)

  assert.equal(calls, 1)

  fail(new Error('SMTP failure'))

  await rejected

  await mail.observe(low)

  await mail.observe(low)

  assert.equal(calls, 2)
})

test('Mac 等不支持采集的平台不发送电量邮件，即使快照残留高低电量也不误提醒', async () => {
  let sent = 0
  const mail = new BatteryMail(
    async () => {
      sent++
    },
    () => 'test@example.com',
  )

  for (const percent of [10, 99]) {
    const snapshot = normalizeWindowsBattery({
      percent,
      flags: percent < 20 ? 0 : 8,
      ac: percent < 20 ? 0 : 1,
    })

    await mail.observe({ ...snapshot, status: 'unsupported' })
  }

  assert.equal(sent, 0)

  await mail.observe(normalizeWindowsBattery({ percent: 10, flags: 0, ac: 0 }))

  assert.equal(sent, 1)
})
