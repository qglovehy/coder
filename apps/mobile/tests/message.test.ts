import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, nextTick, ref } from 'vue'
import { message, messageNotice } from '../src/services/message'
import { useMessageError } from '../src/composables/useMessageError'

test('统一消息为中文，相同文案延长显示，旧提示不能关闭新提示', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })

  context.after(() => message.close())

  message.success('设置已保存')
  const firstId = messageNotice.value!.id

  context.mock.timers.tick(2000)

  message.success('设置已保存')

  assert.equal(messageNotice.value!.id, firstId)

  context.mock.timers.tick(2000)

  assert.equal(messageNotice.value!.text, '设置已保存')

  message.error('Network error')
  const nextId = messageNotice.value!.id

  assert.notEqual(nextId, firstId)

  assert.equal(messageNotice.value!.text, '操作失败，请稍后重试')

  message.close(firstId)

  assert.equal(messageNotice.value!.id, nextId)

  context.mock.timers.tick(4999)

  assert.equal(messageNotice.value!.type, 'error')

  context.mock.timers.tick(1)

  assert.equal(messageNotice.value, null)

  message.warning('请检查邮箱')

  message.close()

  assert.equal(messageNotice.value, null)

  message.info('已提交请求')

  context.mock.timers.tick(3000)

  assert.equal(messageNotice.value, null)
})

test('错误反馈不提示初始或空白状态，相同状态不重复弹出，离开后释放监听', async (context) => {
  const error = ref('')
  const scope = effectScope()

  context.after(() => {
    scope.stop()

    message.close()
  })

  scope.run(() => useMessageError(error, '附件处理失败，请重试'))

  assert.equal(messageNotice.value, null)

  error.value = 'technical detail'

  await nextTick()

  assert.equal(messageNotice.value!.text, '附件处理失败，请重试')

  message.close()

  error.value = 'technical detail'

  await nextTick()

  assert.equal(messageNotice.value, null)

  error.value = ''

  await nextTick()

  assert.equal(messageNotice.value, null)

  scope.stop()

  error.value = 'another error'

  await nextTick()

  assert.equal(messageNotice.value, null)
})

test('清除错误立即关闭对应提示，不关闭后来的其他消息', async (context) => {
  const error = ref('')
  const scope = effectScope()

  context.after(() => {
    scope.stop()

    message.close()
  })

  scope.run(() => useMessageError(error, '附件处理失败，请重试'))

  error.value = '无法选择图片'

  await nextTick()

  assert.equal(messageNotice.value!.text, '附件处理失败，请重试')

  error.value = ''

  await nextTick()

  assert.equal(messageNotice.value, null)

  error.value = '无法读取图片'

  await nextTick()

  message.success('设置已保存')
  const settingsId = messageNotice.value!.id

  error.value = ''

  await nextTick()

  assert.equal(messageNotice.value!.id, settingsId)

  assert.equal(messageNotice.value!.text, '设置已保存')
})
