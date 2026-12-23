import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  PromptQueue,
  type AgentQueuedPrompt,
} from '../src/services/PromptQueue'
import type { RemotePromptQueue } from '@coder/protocol/remote'

/** 生成已验证的排队输入。
 * @param id 幂等输入标识。
 */
function entry(id: string): AgentQueuedPrompt {
  return {
    id,
    projectId: 'p',
    threadId: 't',
    text: id,
    attachments: [],
    status: 'pending',
    error: '',
    settings: { customInstructions: '', emailEnabled: false, emailAddress: '' },
  }
}

test('新会话发送结果未知或已确认时，原会话的其他引导依次继续', async () => {
  let ready = false
  const sent: string[] = []
  const queue = new PromptQueue(
    undefined,
    () => {},
    () => ready,
    async (item) => {
      sent.push(item.id)
    },
  )

  queue.enqueue(entry('transfer'))

  queue.enqueue(entry('next'))

  queue.enqueue(entry('last'))

  queue.take('t', 'transfer', 'transfer', 'reserve')

  ready = true

  queue.complete('t')

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.deepEqual(sent, ['next'])

  assert.equal(queue.snapshot('t').entries[0].movingToNewThread, true)

  assert.throws(() => queue.update('t', 'transfer', true))

  const finished = queue.take('t', 'transfer', 'transfer', 'finish')

  assert.equal(finished.queue.entries[0].status, 'pending')

  assert.deepEqual(
    queue.take('t', 'transfer', 'transfer', 'finish').entry,
    finished.entry,
  )

  queue.complete('t')

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.deepEqual(sent, ['next', 'last'])

  assert.deepEqual(queue.snapshot('t').entries, [])
})

test('发送到新会话期间，主动停止仍暂停原会话的其他引导', async () => {
  let ready = false
  const sent: string[] = []
  const queue = new PromptQueue(
    undefined,
    () => {},
    () => ready,
    async (item) => {
      sent.push(item.id)
    },
  )

  queue.enqueue(entry('transfer'))

  queue.enqueue(entry('next'))

  queue.take('t', 'transfer', 'transfer', 'reserve')

  queue.pause('t')

  ready = true

  const finished = queue.take('t', 'transfer', 'transfer', 'finish')

  assert.match(finished.queue.entries[0].error, new RegExp('上一任务已停止'))

  queue.complete('t')

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.deepEqual(sent, [])

  queue.update('t', 'next', true)

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.deepEqual(sent, ['next'])
})

test('上移引导保存顺序与附件，拒绝过期邻居，暂停状态不会因排序恢复', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'codex-queue-move-'))
  const path = join(directory, 'queue.json')

  context.after(() => {
    assert.ok(directory.startsWith(join(tmpdir(), 'codex-queue-move-')))

    rmSync(directory, { recursive: true, force: true })
  })

  let ready = false
  const sent: string[] = []
  const snapshots: RemotePromptQueue[] = []
  const queue = new PromptQueue(
    path,
    (snapshot) => snapshots.push(snapshot),
    () => ready,
    async (input) => {
      sent.push(input.id)
    },
  )
  const original = {
    ...entry('one'),
    model: 'saved-model',
    attachments: [
      {
        id: 'file',
        name: '附件.txt',
        size: 1,
        mime: 'text/plain',
        kind: 'file' as const,
      },
    ],
  }

  queue.enqueue(original)

  queue.enqueue({ ...entry('foreign'), threadId: 'other' })

  queue.enqueue(entry('two'))

  queue.enqueue(entry('three'))

  const moved = queue.move('t', 'two', 'one')

  assert.deepEqual(
    moved.entries.map((item) => item.id),
    ['two', 'one', 'three'],
  )

  assert.deepEqual(moved.entries[1].attachments, original.attachments)

  assert.equal(moved.entries[1].model, original.model)

  assert.equal(queue.snapshot('other').entries[0].id, 'foreign')

  assert.equal(snapshots.at(-1), moved)

  const saved = JSON.parse(readFileSync(path, 'utf8'))

  assert.deepEqual(
    saved.entries.map((item: AgentQueuedPrompt) => item.id),
    ['two', 'foreign', 'one', 'three'],
  )

  assert.throws(() => queue.move('t', 'two', 'one'), new RegExp('顺序已变化'))

  assert.throws(
    () => queue.move('t', 'two', 'foreign'),
    new RegExp('顺序已变化'),
  )

  assert.throws(() => queue.move('t', 'two', null), new RegExp('上一条引导'))

  queue.pause('t')

  queue.move('t', 'one', 'two')

  assert.equal(queue.snapshot('t').entries[0].status, 'error')

  ready = true

  queue.wake('t')

  assert.deepEqual(sent, [])
})

test('失败后手动发送新任务并完成，不自动重放暂停内容，明确继续后才提交', async () => {
  let ready = false
  const sent: string[] = []
  const queue = new PromptQueue(
    undefined,
    () => {},
    () => ready,
    async (input) => {
      sent.push(input.id)
    },
  )

  queue.enqueue(entry('paused'))

  queue.enqueue(entry('pending'))

  queue.pause('t')
  const paused = queue.snapshot('t').entries

  queue.started('t', { model: 'new' })

  ready = true

  queue.complete('t', 'manual-turn')

  await settled()

  assert.deepEqual(sent, [])

  assert.deepEqual(queue.snapshot('t').entries, paused)

  queue.update('t', 'paused', true)

  await settled()

  assert.deepEqual(sent, ['paused'])
})

test('正在提交的引导不可被移动或跨越，后续待发送内容仍可排序', async () => {
  let finish!: () => void
  const queue = new PromptQueue(
    undefined,
    () => {},
    () => true,
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
  )

  queue.enqueue(entry('sending'))

  queue.enqueue(entry('two'))

  queue.enqueue(entry('three'))

  assert.throws(() => queue.move('t', 'two', 'sending'), new RegExp('正在发送'))

  assert.deepEqual(
    queue.move('t', 'three', 'two').entries.map((item) => item.id),
    ['sending', 'three', 'two'],
  )

  finish()

  await settled()
})

test('新任务开始后空队列不继承上一轮暂停，停止与真实提交失败的现有内容仍保留暂停', async () => {
  let ready = false
  const sent: string[] = []
  const queue = new PromptQueue(
    undefined,
    () => {},
    () => ready,
    async (input) => {
      sent.push(input.id)

      throw new Error('真实提交失败')
    },
  )

  queue.pause('t')

  queue.started('t')

  queue.enqueue(entry('new-task-input'))

  assert.equal(queue.snapshot('t').entries[0].status, 'pending')

  assert.deepEqual(sent, [])

  queue.pause('t')

  queue.started('t')

  assert.equal(queue.snapshot('t').entries[0].status, 'error')

  queue.update('t', 'new-task-input', true)

  ready = true

  queue.wake('t')

  await settled()

  queue.started('t')

  queue.complete('t', 'later-turn')

  await settled()

  assert.deepEqual(sent, ['new-task-input'])

  assert.equal(queue.snapshot('t').entries[0].error, '真实提交失败')
})

test('启动响应不是任务完成：空闲标记滞后、重复旧完成事件也不能连续发完队列', async () => {
  const sent: string[] = []
  const queue = new PromptQueue(
    undefined,
    () => {},
    () => true,
    async (input) => {
      sent.push(input.id)

      return { id: 'turn-' + input.id }
    },
  )

  queue.enqueue(entry('one'))

  queue.enqueue(entry('two'))

  queue.enqueue(entry('three'))

  await settled()

  queue.wake('t')

  await settled()

  assert.deepEqual(sent, ['one'])

  queue.complete('t', 'turn-one')

  await settled()

  assert.deepEqual(sent, ['one', 'two'])

  queue.complete('t', 'turn-one')

  await settled()

  assert.deepEqual(sent, ['one', 'two'])

  queue.complete('t', 'turn-two')

  await settled()

  assert.deepEqual(sent, ['one', 'two', 'three'])
})

test('电脑队列原位编辑保留附件和顺序，直接引导防并发重复，失败留队并暂停', async () => {
  let ready = false
  let finish: () => void = () => {}
  let attempts = 0
  const queue = new PromptQueue(
    undefined,
    () => {},
    () => ready,
    async () => {
      throw new Error('失败后不能自动启动下一任务')
    },
  )
  const first = {
    ...entry('first'),
    attachments: [
      {
        id: 'file',
        name: '图.png',
        size: 1,
        mime: 'image/png',
        kind: 'image' as const,
      },
    ],
  }

  queue.enqueue(first)

  queue.enqueue(entry('second'))

  queue.edit('t', 'first', '修改后的文字', 'first')

  assert.deepEqual(
    queue.snapshot('t').entries.map((item) => item.id),
    ['first', 'second'],
  )

  assert.deepEqual(
    queue.snapshot('t').entries[0].attachments,
    first.attachments,
  )

  assert.throws(
    () => queue.edit('t', 'first', '旧编辑', 'first'),
    new RegExp('其他客户端'),
  )

  await assert.rejects(
    queue.steer(
      't',
      'first',
      async () => {
        attempts++
      },
      'first',
    ),
    new RegExp('其他客户端'),
  )

  assert.equal(attempts, 0)

  assert.equal(queue.snapshot('t').entries[0].status, 'pending')

  const sending = queue.steer('t', 'first', async (input) => {
    attempts++

    assert.equal(input.text, '修改后的文字')

    assert.deepEqual(input.attachments, first.attachments)

    await new Promise<void>((resolve) => {
      finish = resolve
    })
  })

  assert.equal(queue.snapshot('t').entries[0].status, 'sending')

  assert.throws(
    () => queue.edit('t', 'first', '竞争编辑', '修改后的文字'),
    new RegExp('开始发送'),
  )

  await assert.rejects(
    queue.steer('t', 'first', async () => {
      attempts++
    }),
    new RegExp('正在发送'),
  )

  finish()

  await sending

  assert.equal(attempts, 1)

  assert.deepEqual(
    queue.snapshot('t').entries.map((item) => item.id),
    ['second'],
  )

  await assert.rejects(
    queue.steer('t', 'first', async () => {
      attempts++
    }),
    new RegExp('已移除'),
  )

  await queue.steer('t', 'second', async () => {
    throw new Error('任务已结束')
  })

  ready = true

  queue.wake('t')

  await settled()

  assert.equal(queue.snapshot('t').entries[0].status, 'error')

  assert.equal(queue.snapshot('t').entries[0].error, '任务已结束')
})

/** 等待后台调度处理当前任务。 */
async function settled() {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

test('电脑队列取回原子保存附件和模型，响应丢失或代理重启后重复取回不重复提交', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'codex-taken-')), 'queue.json')
  const queue = new PromptQueue(
    path,
    () => {},
    () => false,
    async () => {
      throw new Error('取回不能提交')
    },
  )
  const input = {
    ...entry('edit'),
    model: 'model',
    effort: 'high',
    fast: true,
    attachments: [
      {
        id: 'photo',
        name: '图.png',
        size: 1,
        mime: 'image/png',
        kind: 'image' as const,
      },
    ],
  }

  queue.enqueue(input)

  assert.throws(
    () => queue.take('t', 'edit', '旧文字'),
    new RegExp('其他客户端'),
  )

  assert.equal(queue.snapshot('t').entries.length, 1)

  const taken = queue.take('t', 'edit', 'edit')

  assert.equal(taken.queue.entries.length, 0)

  assert.equal('settings' in taken.entry, false)

  assert.deepEqual(taken.entry.attachments, input.attachments)

  assert.equal(taken.entry.fast, true)

  assert.deepEqual(queue.take('t', 'edit', 'edit').entry, taken.entry)

  const restored = new PromptQueue(
    path,
    () => {},
    () => true,
    async () => {
      throw new Error('取回不能提交')
    },
  )

  assert.deepEqual(restored.take('t', 'edit', 'edit').entry, taken.entry)

  await settled()
})

for (const stopped of [true, false]) {
  test(`电脑删除失败引导不立即提交，${stopped ? '后续停止不恢复' : '任务完成自动续发'}`, async () => {
    let ready = false
    const sent: string[] = []
    const queue = new PromptQueue(
      undefined,
      () => {},
      () => ready,
      async (input) => {
        sent.push(input.id)

        ready = false
      },
    )

    queue.enqueue(entry('failed'))

    queue.enqueue(entry('next'))

    await queue.steer('t', 'failed', async () => {
      throw new Error('引导同步失败')
    })

    queue.update('t', 'failed', false)

    await settled()

    assert.deepEqual(sent, [])

    if (stopped) {
      queue.pause('t')
    }

    ready = true

    queue.complete('t')

    queue.complete('t')

    await settled()

    assert.deepEqual(sent, stopped ? [] : ['next'])
  })
}

test('PC 独立按序调度，重复确认不重发，删除失败项不续发，明确继续后才发送', async () => {
  let ready = false
  let fail = false
  const sent: string[] = []
  const snapshots: RemotePromptQueue[] = []
  const queue = new PromptQueue(
    undefined,
    (snapshot) => snapshots.push(snapshot),
    () => ready,
    async (input) => {
      sent.push(input.id)

      if (fail) {
        throw new Error('任务失败')
      }

      ready = false
    },
  )

  queue.enqueue(entry('one'))

  queue.enqueue(entry('two'))

  queue.enqueue(entry('one'))

  assert.equal(sent.length, 0)

  assert.equal(queue.snapshot('t').entries.length, 2)

  ready = true

  queue.wake('t')

  queue.wake('t')

  await settled()

  assert.deepEqual(sent, ['one'])

  assert.equal(queue.snapshot('t').entries[0].id, 'two')

  assert.ok(queue.accepted('one', 't', 'p'))

  assert.throws(() => queue.accepted('one', 'other', 'p'), new RegExp('不匹配'))

  assert.ok(
    snapshots.every((snapshot) => !('settings' in (snapshot.entries[0] || {}))),
  )

  ready = true

  fail = true

  queue.complete('t')

  await settled()

  queue.enqueue(entry('three'))

  await settled()

  assert.deepEqual(sent, ['one', 'two'])

  assert.equal(queue.snapshot('t').entries[0].status, 'error')

  fail = false

  queue.update('t', 'two', false)

  await settled()

  assert.deepEqual(sent, ['one', 'two'])

  assert.equal(queue.snapshot('t').entries[0].status, 'error')

  queue.update('t', 'three', true)

  await settled()

  assert.deepEqual(sent, ['one', 'two', 'three'])
})

test('任务在启动响应之前完成时正常续发，其他任务的完成标识不能提前释放下一条', async () => {
  const sent: string[] = []
  let release!: () => void
  const queue = new PromptQueue(
    undefined,
    () => {},
    () => true,
    async (input) => {
      sent.push(input.id)

      if (input.id === 'one') {
        await new Promise<void>((resolve) => {
          release = resolve
        })
      }

      return { id: 'turn-' + input.id }
    },
  )

  queue.enqueue(entry('one'))

  queue.enqueue(entry('two'))

  queue.complete('t', 'turn-one')

  assert.deepEqual(sent, ['one'])

  release()

  await settled()

  assert.deepEqual(sent, ['one', 'two'])

  queue.enqueue(entry('three'))

  queue.complete('t', 'turn-one')

  await settled()

  assert.deepEqual(sent, ['one', 'two'])

  queue.complete('t', 'turn-two')

  await settled()

  assert.deepEqual(sent, ['one', 'two', 'three'])
})

test('PC 队列落盘，代理重启保留剩余内容但不自动重放，磁盘错误不接受新条目', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'codex-prompts-')), 'queue.json')
  const queue = new PromptQueue(
    path,
    () => {},
    () => false,
    async () => {},
  )

  queue.enqueue(entry('saved'))
  const data = JSON.parse(readFileSync(path, 'utf8'))

  data.entries[0].resumeAfterCompletion = true

  writeFileSync(path, JSON.stringify(data), 'utf8')

  assert.equal(data.entries[0].text, 'saved')
  const sent: string[] = []
  const restored = new PromptQueue(
    path,
    () => {},
    () => true,
    async (input) => {
      sent.push(input.id)
    },
  )

  restored.complete('t')

  await settled()

  assert.equal(sent.length, 0)

  assert.equal(restored.snapshot('t').entries[0].status, 'error')

  restored.update('t', 'saved', true)

  await settled()

  assert.deepEqual(sent, ['saved'])

  restored.enqueue(entry('saved'))

  await settled()

  assert.equal(sent.length, 1)
  const invalidPath = path + '/nested.json'
  const unavailable = new PromptQueue(
    invalidPath,
    () => {},
    () => false,
    async () => {},
  )

  assert.throws(() => unavailable.enqueue(entry('no-space')))

  assert.equal(unavailable.snapshot('t').entries.length, 0)

  writeFileSync(path, '{}', 'utf8')

  assert.throws(
    () =>
      new PromptQueue(
        path,
        () => {},
        () => true,
        async () => {},
      ),
    new RegExp('损坏'),
  )
})

test('提交未确认及中断都暂停队列，发送中不可删除，排队内容有明确上限', async () => {
  let release!: () => void
  const queue = new PromptQueue(
    undefined,
    () => {},
    () => true,
    () =>
      new Promise<void>((resolve) => {
        release = resolve
      }),
  )

  queue.enqueue(entry('in-flight'))

  assert.throws(
    () => queue.update('t', 'in-flight', false),
    new RegExp('已开始'),
  )

  queue.enqueue(entry('next'))

  queue.pause('t')

  release()

  await settled()

  assert.equal(queue.snapshot('t').entries[0].status, 'error')
  const full = new PromptQueue(
    undefined,
    () => {},
    () => false,
    async () => {},
  )

  for (let i = 0; i < 20; i++) {
    full.enqueue(entry('item-' + i))
  }

  assert.throws(() => full.enqueue(entry('overflow')), new RegExp('已满'))
})

test('Model changes persist unsent entries and leave sending and foreign entries untouched', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'codex-queue-model-'))
  const path = join(directory, 'queue.json')

  context.after(() => rmSync(directory, { recursive: true, force: true }))

  let ready = false
  let finish!: () => void
  const submitted: AgentQueuedPrompt[] = []
  const queue = new PromptQueue(
    path,
    () => {},
    () => ready,
    async (input) => {
      submitted.push(structuredClone(input))

      await new Promise<void>((resolve) => {
        finish = resolve
      })
    },
  )

  queue.enqueue({ ...entry('first'), model: 'old', fast: true })

  queue.enqueue({ ...entry('second'), model: 'old', fast: true })

  queue.enqueue({ ...entry('foreign'), threadId: 'other', model: 'old' })

  ready = true

  queue.wake('t')

  const snapshot = queue.selectExecution('t', {
    model: 'new',
    effort: 'high',
    fast: false,
  })

  assert.equal(snapshot.entries[0].model, 'old')

  assert.equal(submitted[0].model, 'old')

  assert.equal(snapshot.entries[1].model, 'new')

  assert.equal(snapshot.entries[1].fast, false)

  assert.equal(queue.snapshot('other').entries[0].model, 'old')

  const restored = new PromptQueue(
    path,
    () => {},
    () => false,
    async () => {},
  )

  assert.equal(restored.snapshot('t').entries[1].model, 'new')

  assert.equal(restored.snapshot('t').entries[1].status, 'error')

  const paused = restored.selectExecution('t', { model: 'latest' })

  assert.equal(paused.entries[1].model, 'latest')

  assert.equal(paused.entries[1].status, 'error')

  assert.equal(submitted.length, 1)

  ready = false

  finish()

  await new Promise((resolve) => setImmediate(resolve))

  ready = true

  queue.complete('t')

  assert.equal(submitted[1].model, 'new')

  assert.equal(submitted[1].effort, 'high')

  assert.equal(submitted[1].fast, false)

  finish()

  await new Promise((resolve) => setImmediate(resolve))
})

test('切换模型确认后恢复失败队列，按新配置顺序发送且不重复提交', async () => {
  let ready = false
  const sent: AgentQueuedPrompt[] = []
  const queue = new PromptQueue(
    undefined,
    () => {},
    () => ready,
    async (input) => {
      sent.push(structuredClone(input))
    },
  )

  queue.enqueue({ ...entry('first'), model: 'limited' })

  queue.enqueue({ ...entry('second'), model: 'limited' })

  queue.pause('t', true)

  ready = true
  const execution = { model: 'available', effort: 'high', fast: true }

  queue.selectExecution('t', execution)

  assert.equal(queue.snapshot('t').entries[0].model, 'available')

  assert.equal(queue.snapshot('t').entries[0].status, 'error')

  assert.equal(sent.length, 0)

  queue.selectExecution('t', execution, true)

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.deepEqual(
    sent.map((item) => item.id),
    ['first'],
  )

  assert.equal(queue.snapshot('t').entries[0].status, 'pending')

  queue.complete('t')

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.deepEqual(
    sent.map((item) => item.id),
    ['first', 'second'],
  )

  assert.ok(
    sent.every(
      (item) =>
        item.model === 'available' && item.effort === 'high' && item.fast,
    ),
  )

  queue.selectExecution('t', execution, true)

  assert.equal(sent.length, 2)
})

for (const error of [
  'usage limit reached',
  '模型额度不足',
  '请求超时，结果未知',
]) {
  test(`切换模型仅恢复明确限额拒绝：${error}`, async () => {
    const sent: string[] = []
    const queue = new PromptQueue(
      undefined,
      () => {},
      () => true,
      async (input) => {
        if (input.model === 'limited') {
          throw new Error(error)
        }

        sent.push(input.id)
      },
    )

    queue.enqueue({ ...entry('first'), model: 'limited' })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(queue.snapshot('t').entries[0].status, 'error')

    queue.selectExecution('t', { model: 'available' }, true)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.deepEqual(sent, error.includes('未知') ? [] : ['first'])
  })
}

test('主动停止和重启未确认内容在切换模型后仍保持暂停', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'codex-queue-stop-model-'))
  const path = join(root, 'queue.json')

  context.after(() => {
    assert.ok(root.startsWith(join(tmpdir(), 'codex-queue-stop-model-')))

    rmSync(root, { recursive: true, force: true })
  })

  let ready = false
  let sends = 0
  const queue = new PromptQueue(
    path,
    () => {},
    () => ready,
    async () => {
      sends++
    },
  )

  queue.enqueue({ ...entry('stopped'), model: 'old' })

  queue.pause('t')

  ready = true

  queue.selectExecution('t', { model: 'new' }, true)

  assert.equal(queue.snapshot('t').entries[0].status, 'error')

  assert.equal(sends, 0)
  const restored = new PromptQueue(
    path,
    () => {},
    () => true,
    async () => {
      sends++
    },
  )

  restored.selectExecution('t', { model: 'latest' }, true)

  assert.equal(restored.snapshot('t').entries[0].status, 'error')

  assert.equal(sends, 0)
})

test('限额拒绝响应晚于模型切换时，仍自动用新模型重试且后续保持顺序', async () => {
  let reject!: (error: Error) => void
  const sent: string[] = []
  const queue = new PromptQueue(
    undefined,
    () => {},
    () => true,
    async (input) => {
      if (input.model === 'limited') {
        await new Promise<void>((_resolve, fail) => {
          reject = fail
        })
      }

      sent.push(input.id)
    },
  )

  queue.enqueue({ ...entry('first'), model: 'limited' })

  queue.enqueue({ ...entry('second'), model: 'limited' })

  queue.selectExecution('t', { model: 'available' }, true)

  reject(new Error('usage limit reached'))

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.deepEqual(sent, ['first'])

  assert.equal(queue.snapshot('t').entries[0].model, 'available')

  queue.complete('t')

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.deepEqual(sent, ['first', 'second'])

  queue.complete('t')

  queue.enqueue({ ...entry('new-request'), model: 'limited' })

  reject(new Error('usage limit reached'))

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.deepEqual(sent, ['first', 'second'])

  assert.equal(queue.snapshot('t').entries[0].status, 'error')

  assert.equal(queue.snapshot('t').entries[0].model, 'limited')
})

test('切换模型后主动停止，不因迟到的限额错误恢复发送', async () => {
  let reject!: (error: Error) => void
  let sends = 0
  const queue = new PromptQueue(
    undefined,
    () => {},
    () => true,
    async () => {
      sends++

      await new Promise<void>((_resolve, fail) => {
        reject = fail
      })
    },
  )

  queue.enqueue({ ...entry('stopped'), model: 'limited' })

  queue.selectExecution('t', { model: 'available' }, true)

  queue.pause('t')

  reject(new Error('usage limit reached'))

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(sends, 1)

  assert.equal(queue.snapshot('t').entries[0].status, 'error')
})
