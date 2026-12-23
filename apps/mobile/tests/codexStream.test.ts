import assert from 'node:assert/strict'
import test from 'node:test'
import { useCodexStream } from '../src/composables/useCodexStream'

test('持续输出暂缓当前会话快照，停止输出二十秒后恢复，切换会话与断线不复用旧状态', (context) => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const previousFrame = Object.getOwnPropertyDescriptor(
    globalThis,
    'requestAnimationFrame',
  )
  const previousCancel = Object.getOwnPropertyDescriptor(
    globalThis,
    'cancelAnimationFrame',
  )

  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: () => 1,
  })

  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    value: () => {},
  })

  context.after(() => {
    for (const [key, descriptor] of [
      ['requestAnimationFrame', previousFrame],
      ['cancelAnimationFrame', previousCancel],
    ] as const) {
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, key)
      }
    }
  })
  const consumed: unknown[] = []
  const stream = useCodexStream((messages) => consumed.push(...messages))

  assert.equal(stream.recentOutput('thread'), false)

  stream.push({
    version: 1,
    type: 'event',
    action: 'turn.delta',
    payload: {
      threadId: 'thread',
      turnId: 'turn',
      itemId: 'item',
      delta: '正文',
    },
  })

  stream.flush()

  assert.equal(consumed.length, 1)

  assert.equal(stream.recentOutput('thread'), true)

  assert.equal(stream.recentOutput('other-thread'), false)

  context.mock.timers.tick(19999)

  assert.equal(stream.recentOutput('thread'), true)

  context.mock.timers.tick(1)

  assert.equal(stream.recentOutput('thread'), false)

  stream.push({
    version: 1,
    type: 'event',
    action: 'turn.delta',
    payload: {
      threadId: 'thread',
      turnId: 'turn',
      itemId: 'item',
      delta: '续写',
    },
  })

  assert.equal(stream.recentOutput('thread'), true)

  stream.dispose()

  assert.equal(stream.recentOutput('thread'), false)
})
