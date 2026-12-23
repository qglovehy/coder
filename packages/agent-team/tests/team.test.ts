import assert from 'node:assert/strict'
import test from 'node:test'
import {
  assignment,
  analystPrompt,
  commanderPrompt,
  delegationPrompt,
  retrievalPrompt,
  sharedSkills,
} from '../src/index'

test('单纯读改本机文件属于简单任务，执行时保留文件位置和操作范围', () => {
  assert.ok(
    commanderPrompt.includes('只需读取本机已有文件的内容，或按用户要求修改'),
  )

  assert.ok(commanderPrompt.includes('修改后在同一任务内读回核对'))

  assert.match(
    commanderPrompt,
    new RegExp('简单任务用 project[.]task.*showTaskCard:false'),
  )

  assert.match(commanderPrompt, new RegExp('创建文件.*showTaskCard:true'))

  const job = assignment(
    { name: '助理', instructions: '核对结果。' },
    { goal: '调整会议时间', task: '修改桌面待办.txt', acceptance: '读回时间' },
    '把会议时间改为下午三点',
    true,
  )

  assert.ok(job.instructions.includes('在原位置按用户指定的范围操作'))

  assert.ok(job.instructions.includes('修改后读回核对'))
})

test('共享工作要求，岗位由当前库决定，用户原话不进入通用提示词', () => {
  const job = assignment(
    { name: '无障碍检查', instructions: '验证键盘焦点。' },
    { goal: '可操作', task: '检查登录', acceptance: '可用 Tab' },
    '独立原话',
  )

  for (const skill of Object.values(sharedSkills)) {
    for (const value of [
      commanderPrompt,
      job.instructions,
      analystPrompt('news'),
    ]) {
      assert.ok(value.includes(skill))
    }
  }

  assert.match(job.instructions, new RegExp('验证键盘焦点'))

  assert.doesNotMatch(job.instructions, new RegExp('独立原话'))

  assert.match(job.text, new RegExp('独立原话'))

  assert.match(delegationPrompt, new RegExp('agent.create'))

  assert.match(delegationPrompt, new RegExp('agent.update'))

  assert.match(retrievalPrompt, new RegExp('只读'))

  assert.match(analystPrompt('mail'), new RegExp('截止时间'))
})
