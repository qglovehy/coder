import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InputHistory } from '../src/services/inputHistory'
import { codexWindows } from '../src/services/usageWindows'

test('输入历史有界导航，恢复草稿，手动输入后重置导航', () => {
  const history = new InputHistory()

  assert.equal(history.previous('草稿', ['第一条', '第二条']), '第二条')

  assert.equal(history.previous('第二条', []), '第一条')

  assert.equal(history.previous('第一条', []), '第一条')

  assert.equal(history.next('第一条'), '第二条')

  assert.equal(history.next('第二条'), '草稿')

  assert.equal(history.next('草稿'), '草稿')

  history.reset()

  assert.equal(history.previous('新草稿', []), '新草稿')

  assert.equal(history.previous('新草稿', ['新历史']), '新历史')

  assert.equal(history.next('新历史'), '新草稿')
})

test('额度只取 Codex，五小时始终在七天前，缺失窗口不伪造额度', () => {
  const five = { usedPercent: 20, windowDurationMins: 300, resetsAt: 1 }
  const seven = { usedPercent: 40, windowDurationMins: 10080, resetsAt: 2 }
  const result = codexWindows({
    fetchedAt: 1,
    buckets: [
      {
        id: 'gpt-reserve',
        name: 'gpt-reserve',
        primary: seven,
        secondary: null,
      },
      { id: 'codex', name: 'codex', primary: seven, secondary: five },
    ],
  })

  assert.deepEqual(
    result.map((item) => item.window),
    [five, seven],
  )

  assert.deepEqual(
    codexWindows({ buckets: [], fetchedAt: 0 }).map((item) => item.window),
    [null, null],
  )
})
