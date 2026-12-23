import assert from 'node:assert/strict'
import test from 'node:test'
import { computed, effectScope, nextTick, ref } from 'vue'
import {
  isCodexExitError,
  workspaceErrorText,
} from '../src/services/workspaceErrors'
import { useMessageError } from '../src/composables/useMessageError'
import { message, messageNotice } from '../src/services/message'

test('Codex 退出通知不在工作区显示，普通错误仍显示，额度错误沿用会话内反馈', () => {
  for (const error of [
    'Codex 进程已退出，请重启电脑代理',
    'Codex 未运行，请重启电脑代理',
    'Codex 进程已退出',
    'Codex 进程已退出：0',
    'Codex 进程已退出：1',
    'Codex 进程已退出：-1',
    'Codex 进程已退出：null',
    '电脑上的 Codex 已退出，请重启电脑代理',
    "You've hit your usage limit.",
    '会话正在处理，请稍后重试',
  ]) {
    assert.equal(workspaceErrorText(error), '', error)
  }

  for (const error of [
    '',
    '连接已断开',
    '认证失败',
    'Permission denied',
    '文件保存失败：Codex 进程已退出',
    'Codex 进程已退出，文件未保存',
    'Deep Code 执行失败，退出码：1',
    '项目内的会话正在处理，请稍后重试',
    '删除失败：会话正在处理，请稍后重试',
  ]) {
    assert.equal(workspaceErrorText(error), error)
  }
})

test('Codex 退出通知可触发代理重启入口，其他错误不触发', () => {
  assert.equal(isCodexExitError('Codex 进程已退出，请重启电脑代理'), true)

  assert.equal(isCodexExitError('Codex 未运行，请重启电脑代理'), true)

  assert.equal(isCodexExitError('Codex 进程已退出：0'), true)

  assert.equal(isCodexExitError('文件保存失败：Codex 进程已退出'), false)

  assert.equal(isCodexExitError('连接已断开'), false)
})

test('CLI 初始化提示不依赖登录状态，实际失败仍然显示', () => {
  for (const provider of ['Codex', 'Grok', 'Deep Code', 'Codex', 'Deep Code']) {
    const error = `${provider} CLI 正在初始化`

    assert.equal(workspaceErrorText(error), '')

    assert.equal(workspaceErrorText(error, { state: 'authenticated' }), '')

    assert.equal(workspaceErrorText(` ${error} `, null), '')
  }

  for (const error of [
    'Deep Code CLI 初始化失败',
    '文件保存失败：Deep Code CLI 正在初始化',
    'Deep Code CLI 正在初始化，文件未保存',
  ]) {
    assert.equal(workspaceErrorText(error), error)
  }
})

test('Codex 会话路由失败提示检查电脑网络，登录面板已提示时省略通知', () => {
  const error = 'workspace routing discovery failed'

  assert.match(
    workspaceErrorText(error),
    new RegExp('请检查电脑端网络和代理.*重试'),
  )

  assert.equal(
    workspaceErrorText(error, {
      state: 'unavailable',
      message:
        '无法连接 Codex 工作区。请检查电脑端网络和代理。恢复后点「重新检查」。',
    }),
    '',
  )
})

test('退出和初始化通知不触发 toast，切换通知时关闭旧 toast，同时保留原始错误', async () => {
  const scope = effectScope()
  const error = ref('')

  message.close()

  scope.run(() =>
    useMessageError(computed(() => workspaceErrorText(error.value))),
  )

  try {
    error.value = 'Codex 进程已退出，请重启电脑代理'

    await nextTick()

    assert.equal(messageNotice.value, null)

    assert.equal(error.value, 'Codex 进程已退出，请重启电脑代理')

    error.value = '文件保存失败'

    await nextTick()

    assert.equal(messageNotice.value?.text, '文件保存失败')

    error.value = 'Codex 进程已退出：0'

    await nextTick()

    assert.equal(messageNotice.value, null)

    assert.equal(error.value, 'Codex 进程已退出：0')

    error.value = '会话正在处理，请稍后重试'

    await nextTick()

    assert.equal(messageNotice.value, null)

    assert.equal(error.value, '会话正在处理，请稍后重试')

    error.value = 'Deep Code CLI 正在初始化'

    await nextTick()

    assert.equal(messageNotice.value, null)

    assert.equal(error.value, 'Deep Code CLI 正在初始化')
  } finally {
    scope.stop()

    message.close()
  }
})

test('模型容量不足显示可执行提示，发送受阻时显示具体原因', async () => {
  const scope = effectScope()
  const error = ref('')
  const visible = computed(() => workspaceErrorText(error.value))

  scope.run(() => useMessageError(visible))

  try {
    error.value = 'Selected model is at capacity. Please try a different model.'

    await nextTick()

    assert.equal(
      messageNotice.value?.text,
      '当前模型繁忙，请切换模型或稍后重新发送。',
    )

    assert.equal(
      error.value,
      'Selected model is at capacity. Please try a different model.',
    )

    error.value = '请先结束当前任务并处理电脑队列，再切换执行方式或修改会话'

    await nextTick()

    assert.equal(messageNotice.value?.text, error.value)
  } finally {
    scope.stop()

    message.close()
  }
})

test('登录页接管未登录和未就绪提示，实际操作与连接失败继续反馈', () => {
  for (const state of [
    'required',
    'pending',
    'preparing',
    'unavailable',
  ] as const) {
    for (const error of [
      '请登录 Grok',
      '请先登录 Grok',
      'Grok CLI 未就绪，请检查电脑端配置并重启 Grok 代理',
      'Deep Code CLI 正在初始化',
    ]) {
      assert.equal(workspaceErrorText(error, { state }), '')
    }

    for (const error of ['文件保存失败', '连接已断开', 'Permission denied']) {
      assert.equal(workspaceErrorText(error, { state }), error)
    }
  }

  assert.equal(
    workspaceErrorText('Grok 登录服务不可用', {
      state: 'unavailable',
      message: 'Grok 登录服务不可用',
    }),
    '',
  )

  assert.equal(workspaceErrorText('请登录 Grok'), '请登录 Grok')

  assert.equal(
    workspaceErrorText('请登录 Grok', { state: 'authenticated' }),
    '请登录 Grok',
    '已登录时发生的新授权失败仍需处理',
  )
})
