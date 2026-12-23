import assert from 'node:assert/strict'
import test from 'node:test'
import { CompletionMail } from '../src/services/CompletionMail'
import { userSettings } from '../src/services/UserSettings'

const enabled = {
  customInstructions: '',
  emailEnabled: true,
  emailAddress: 'receiver@example.com',
}

test('默认不开邮件；启用后按任务开始时的收信地址发送一次真实结果，重复事件不重复发信', async () => {
  const sent: { to: string; subject: string; text: string }[] = []
  const mail = new CompletionMail(
    async (content) => {
      sent.push(content)
    },
    () => true,
  )

  mail.begin('thread', '项目', '要求', userSettings(undefined))

  mail.started('thread', 'disabled')

  await mail.completed('thread', {
    id: 'disabled',
    status: 'completed',
    items: [],
  })

  assert.equal(sent.length, 0)

  mail.begin('thread', '项目\r\n换行', '用户要求', enabled)

  mail.started('thread', 'turn')

  mail.started('thread', 'stale-turn')

  mail.reply('thread', 'turn', 'agent', '最终回复')

  await mail.completed('thread', {
    id: 'stale-turn',
    status: 'completed',
    items: [],
  })

  assert.equal(sent.length, 0)

  const completed = {
    id: 'turn',
    status: 'completed' as const,
    items: [
      { id: 'final', type: 'agentMessage' as const, text: '完整执行结果' },
    ],
  }

  await Promise.all([
    mail.completed('thread', completed),
    mail.completed('thread', completed),
  ])

  assert.equal(sent.length, 1)

  assert.equal(sent[0].to, enabled.emailAddress)

  assert.match(sent[0].text, new RegExp('用户要求[\\s\\S]*完整执行结果'))

  assert.doesNotMatch(sent[0].subject, new RegExp('[\\r\\n]'))
})

test('完成事件没有执行项时使用助手流式结果；失败、停止与取消不发邮件', async () => {
  const sent: { text: string }[] = []
  const mail = new CompletionMail(
    async (content) => {
      sent.push(content)
    },
    () => true,
  )

  mail.begin('thread', '项目', '要求', enabled)

  mail.started('thread', 'turn')

  mail.reply('thread', 'turn', 'agent', '最终', true)

  mail.reply('thread', 'turn', 'agent', '结果', true)

  await mail.completed('thread', { id: 'turn', status: 'completed', items: [] })

  assert.match(sent[0].text, new RegExp('最终结果'))

  for (const status of ['failed', 'interrupted'] as const) {
    mail.begin('thread', '项目', '要求', enabled)

    mail.started('thread', status)

    await mail.completed('thread', { id: status, status, items: [] })
  }

  mail.begin('thread', '项目', '要求', enabled)

  mail.started('thread', 'cancelled')

  mail.cancel('thread')

  await mail.completed('thread', {
    id: 'cancelled',
    status: 'completed',
    items: [],
  })

  assert.equal(sent.length, 1)

  const unconfigured = new CompletionMail(
    async () => {},
    () => false,
  )

  assert.throws(
    () => unconfigured.begin('thread', '项目', '要求', enabled),
    new RegExp('SMTP'),
  )
})

test('设置兼容旧客户端，限制提示词长度并拒绝多收件人和邮件头注入', () => {
  assert.deepEqual(userSettings(undefined), {
    customInstructions: '',
    emailEnabled: false,
    emailAddress: '',
  })

  assert.equal(
    userSettings({ ...enabled, customInstructions: '  始终使用中文  ' })
      .customInstructions,
    '始终使用中文',
  )

  assert.throws(
    () => userSettings({ ...enabled, customInstructions: '字'.repeat(16001) }),
    new RegExp('16000'),
  )

  for (const emailAddress of [
    'a@example.com,b@example.com',
    'a@example.com\r\nBcc:b@example.com',
    'bad',
    '',
  ]) {
    assert.throws(
      () => userSettings({ ...enabled, emailAddress }),
      new RegExp('邮箱'),
    )
  }
})
