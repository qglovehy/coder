import assert from 'node:assert/strict'
import { test } from 'node:test'
import { effectScope, nextTick, ref } from 'vue'
import { usePromptQueue } from '../src/composables/usePromptQueue'
import type { AttachmentDraft } from '../src/composables/useAttachments'

test('本机转发条目等待确认时不挡住后续引导，移除后也不暂停', async () => {
  const scope = effectScope()
  const ready = ref(false)
  const sent: string[] = []
  const queue = scope.run(() =>
    usePromptQueue({
      context: () => 'current',
      ready: () => ready.value,
      busy: () => false,
      canAutoSend: () => true,
      dispatch: async (entry) => {
        sent.push(entry.id)

        return true
      },
    }),
  )!
  const base = {
    context: 'current',
    text: '引导',
    attachments: [],
    model: '',
    effort: '',
  }

  try {
    const transfer = queue.enqueue(base)
    const next = queue.enqueue(base)
    const reserved = queue.current.value[0]

    reserved.movingToNewThread = true

    reserved.status = 'error'

    ready.value = true

    await nextTick()

    assert.deepEqual(sent, [next])

    assert.equal(await queue.dispatch(transfer), false)

    ready.value = false
    const last = queue.enqueue(base)

    queue.remove(transfer)

    assert.equal(queue.current.value[0].status, 'pending')

    ready.value = true

    await nextTick()

    assert.deepEqual(sent, [next, last])
  } finally {
    scope.stop()
  }
})

test('本机引导上移只影响当前会话，附件和模型保留，失败队列不因调整位置而续发', async () => {
  const scope = effectScope()
  const ready = ref(false)
  const sent: string[] = []
  const queue = scope.run(() =>
    usePromptQueue({
      context: () => 'current',
      ready: () => ready.value,
      busy: () => false,
      canAutoSend: () => true,
      dispatch: async (entry) => {
        sent.push(entry.id)

        return true
      },
    }),
  )!
  const base = {
    context: 'current',
    text: '引导',
    attachments: [],
    model: 'saved',
    effort: 'high',
  }

  try {
    const one = queue.enqueue(base)
    const foreign = queue.enqueue({ ...base, context: 'other' })
    const two = queue.enqueue(base)
    const three = queue.enqueue(base)

    queue.move(two, one)

    assert.deepEqual(
      queue.current.value.map((entry) => entry.id),
      [two, one, three],
    )

    assert.equal(queue.entries.value[1].id, foreign)

    assert.equal(queue.current.value[0].model, 'saved')

    queue.move(two, foreign)

    assert.deepEqual(
      queue.current.value.map((entry) => entry.id),
      [two, one, three],
    )

    queue.current.value[0].status = 'error'

    queue.current.value[0].error = '未确认的提交'

    queue.move(one, two)

    ready.value = true

    await nextTick()

    assert.deepEqual(sent, [])

    assert.equal(queue.current.value[0].status, 'error')

    await queue.dispatch(one)

    await nextTick()

    assert.deepEqual(sent, [one])

    assert.equal(queue.current.value[0].id, two)
  } finally {
    queue.clear()

    scope.stop()
  }
})

test('压缩期间的引导仅在恢复成功且原会话可发送时自动提交，发送失败不自动重试', async () => {
  const scope = effectScope()
  const context = ref('original')
  const ready = ref(false)
  const resume = ref(false)
  let attempts = 0
  const queue = scope.run(() =>
    usePromptQueue({
      context: () => context.value,
      ready: () => ready.value,
      busy: () => true,
      canAutoSend: () => true,
      submitWhileBusy: () => true,
      canResumeAfterCompaction: () => resume.value,
      dispatch: async () => {
        attempts++

        throw new Error('引导提交失败')
      },
    }),
  )!

  try {
    queue.enqueue({
      context: 'original',
      text: '压缩后继续',
      attachments: [],
      model: '',
      effort: '',
      afterCompaction: 'steer',
    })

    await nextTick()

    ready.value = true

    await nextTick()

    assert.equal(attempts, 0)

    context.value = 'other'

    resume.value = true

    await nextTick()

    assert.equal(attempts, 0)

    context.value = 'original'

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(attempts, 1)

    assert.equal(queue.current.value[0].status, 'error')

    ready.value = false

    await nextTick()

    ready.value = true

    await nextTick()

    assert.equal(attempts, 1)
  } finally {
    scope.stop()
  }
})

for (const completed of [true, false]) {
  test(`删除失败的引导后任务${completed ? '正常完成自动续发' : '停止仍保留暂停'}`, async () => {
    const scope = effectScope()
    const busy = ref(true)
    const sent: string[] = []
    const queue = scope.run(() =>
      usePromptQueue({
        context: () => 'thread',
        ready: () => true,
        busy: () => busy.value,
        completed: () => completed,
        canAutoSend: () => completed,
        dispatch: async (input, steer) => {
          sent.push(input.text)

          if (steer) {
            throw new Error('引导同步失败')
          }

          busy.value = true

          return true
        },
      }),
    )!

    try {
      const input = {
        context: 'thread',
        attachments: [],
        model: '',
        effort: '',
      }
      const first = queue.enqueue({ ...input, text: '失败项' })

      queue.enqueue({ ...input, text: '下一条' })

      await queue.dispatch(first, true)

      queue.remove(first)

      await nextTick()

      assert.deepEqual(sent, ['失败项'])

      busy.value = false

      await nextTick()

      await nextTick()

      assert.deepEqual(sent, completed ? ['失败项', '下一条'] : ['失败项'])

      if (!completed) {
        assert.equal(queue.current.value[0].status, 'error')

        assert.equal(queue.current.value[0].resumeAfterCompletion, false)
      }
    } finally {
      scope.stop()
    }
  })
}

test('删除失败的本地队列项不会发送下一条，明确继续后才提交', async () => {
  const scope = effectScope()
  let fail = true
  const sent: string[] = []
  const queue = scope.run(() =>
    usePromptQueue({
      context: () => 'thread',
      ready: () => true,
      busy: () => false,
      canAutoSend: () => true,
      dispatch: async (input) => {
        sent.push(input.text)

        if (fail) {
          throw new Error('同步失败')
        }

        return true
      },
    }),
  )!

  try {
    const input = { context: 'thread', attachments: [], model: '', effort: '' }
    const first = queue.enqueue({ ...input, text: '第一条' })
    const second = queue.enqueue({ ...input, text: '第二条' })

    await nextTick()

    await nextTick()

    assert.deepEqual(sent, ['第一条'])

    queue.remove(first)

    await nextTick()

    assert.deepEqual(sent, ['第一条'])

    assert.equal(queue.current.value[0].status, 'error')

    fail = false

    await queue.dispatch(second, false)

    assert.deepEqual(sent, ['第一条', '第二条'])
  } finally {
    scope.stop()
  }
})

test('执行中入队不发送，点击引导仅提交一条，正常完成后按顺序续发', async () => {
  const scope = effectScope()
  const busy = ref(true)
  const calls: { text: string; steer: boolean }[] = []
  const queue = scope.run(() =>
    usePromptQueue({
      context: () => 'project:thread',
      ready: () => true,
      busy: () => busy.value,
      canAutoSend: () => true,
      dispatch: async (entry, steer) => {
        calls.push({ text: entry.text, steer })

        if (!steer) {
          busy.value = true
        }

        return true
      },
    }),
  )!
  const input = {
    context: 'project:thread',
    attachments: [],
    model: 'model',
    effort: 'low',
  }
  const first = queue.enqueue({ ...input, text: '先测试' })

  queue.enqueue({ ...input, text: '再修复' })

  await nextTick()

  assert.equal(calls.length, 0)

  assert.equal(await queue.dispatch(first), true)

  assert.deepEqual(calls, [{ text: '先测试', steer: true }])

  assert.equal(queue.current.value.length, 1)

  busy.value = false

  await nextTick()

  await nextTick()

  assert.deepEqual(calls[1], { text: '再修复', steer: false })

  scope.stop()
})

test('切换会话不串队，失败保留附件且重连不自动重发，删除释放资源', async () => {
  const scope = effectScope()
  const context = ref('project:first')
  const ready = ref(true)
  let attempts = 0
  let disposed = 0
  const file = {
    removed: false,
    source: { dispose: () => disposed++ },
  } as AttachmentDraft
  const queue = scope.run(() =>
    usePromptQueue({
      context: () => context.value,
      ready: () => ready.value,
      busy: () => true,
      canAutoSend: () => false,
      dispatch: async () => {
        attempts++

        throw new Error('当前任务已结束')
      },
    }),
  )!
  const id = queue.enqueue({
    context: context.value,
    text: '补充要求',
    attachments: [file],
    model: '',
    effort: '',
  })

  context.value = 'project:second'

  assert.equal(await queue.dispatch(id), false)

  assert.equal(attempts, 0)

  assert.equal(queue.current.value.length, 0)

  context.value = 'project:first'

  assert.equal(await queue.dispatch(id), false)

  assert.equal(queue.current.value[0].status, 'error')

  assert.equal(disposed, 0)

  ready.value = false

  await nextTick()

  ready.value = true

  await nextTick()

  assert.equal(attempts, 1)

  queue.remove(id)

  assert.equal(disposed, 1)

  scope.stop()
})

test('中断后不自动续发，处理中防重复和删除，成功才释放附件', async () => {
  const scope = effectScope()
  let complete!: (value: boolean) => void
  let disposed = 0
  const queue = scope.run(() =>
    usePromptQueue({
      context: () => 'project:thread',
      ready: () => true,
      busy: () => false,
      canAutoSend: () => false,
      dispatch: () =>
        new Promise<boolean>((resolve) => {
          complete = resolve
        }),
    }),
  )!
  const id = queue.enqueue({
    context: 'project:thread',
    text: '要求',
    attachments: [
      {
        removed: false,
        source: { dispose: () => disposed++ },
      } as AttachmentDraft,
    ],
    model: '',
    effort: '',
  })

  await nextTick()

  assert.equal(queue.current.value.length, 1)
  const pending = queue.dispatch(id, false)

  await queue.dispatch(id, false)

  queue.remove(id)

  assert.equal(queue.take(id), undefined)

  assert.equal(queue.current.value.length, 1)

  assert.equal(disposed, 0)

  complete(true)

  await pending

  assert.equal(disposed, 1)

  assert.equal(queue.current.value.length, 0)

  scope.stop()
})

test('重新编辑移出队列并转交文字和附件，完成任务后不会自动发送被取出的条目', async () => {
  const scope = effectScope()
  const busy = ref(true)
  const context = ref('project:first')
  let disposed = 0
  let dispatched = 0
  const file = {
    key: 'image',
    preview: 'cached-preview',
    removed: false,
    source: { dispose: () => disposed++ },
  } as AttachmentDraft
  const queue = scope.run(() =>
    usePromptQueue({
      context: () => context.value,
      ready: () => true,
      busy: () => busy.value,
      canAutoSend: () => true,
      dispatch: async () => {
        dispatched++

        return true
      },
    }),
  )!
  const text = '需要重新编辑的长文本\n'.repeat(100)
  const id = queue.enqueue({
    context: context.value,
    text,
    attachments: [file],
    model: 'saved-model',
    effort: 'high',
  })

  context.value = 'project:second'

  assert.equal(queue.take(id), undefined)

  assert.equal(queue.entries.value.length, 1)

  context.value = 'project:first'

  const draft = queue.take(id)!

  assert.equal(draft.text, text)

  assert.equal(draft.model, 'saved-model')

  assert.equal(draft.effort, 'high')

  assert.equal(draft.attachments[0].preview, 'cached-preview')

  assert.equal(draft.attachments[0].removed, false)

  assert.equal(queue.current.value.length, 0)

  assert.equal(queue.take(id), undefined)

  busy.value = false

  await nextTick()

  queue.clear()

  assert.equal(dispatched, 0)

  assert.equal(disposed, 0)

  // 移回输入框后只有新的所有者释放附件，队列不再重复释放预览。
  draft.attachments[0].source.dispose()

  assert.equal(disposed, 1)

  scope.stop()
})

test('后台完成不发送，返回前台恢复连接后按完成顺序自动发送且不重复', async () => {
  const scope = effectScope()
  const ready = ref(true)
  const busy = ref(true)
  const calls: string[] = []
  const queue = scope.run(() =>
    usePromptQueue({
      context: () => 'project:thread',
      ready: () => ready.value,
      busy: () => busy.value,
      canAutoSend: () => true,
      dispatch: async (entry) => {
        calls.push(entry.text)

        busy.value = true

        return true
      },
    }),
  )!
  const id = queue.enqueue({
    context: 'project:thread',
    text: '原来的问题',
    attachments: [],
    model: '',
    effort: '',
  })

  await nextTick()

  ready.value = false

  busy.value = false

  await nextTick()

  assert.deepEqual(calls, [])

  ready.value = true

  await nextTick()

  await nextTick()

  assert.deepEqual(calls, ['原来的问题'])

  await queue.dispatch(id, false)

  await queue.dispatch(id, false)

  assert.deepEqual(calls, ['原来的问题'])

  assert.equal(queue.current.value.length, 0)

  queue.enqueue({
    context: 'project:thread',
    text: '恢复后新提交的要求',
    attachments: [],
    model: '',
    effort: '',
  })

  await nextTick()

  assert.deepEqual(calls, ['原来的问题'])

  busy.value = false

  await nextTick()

  await nextTick()

  assert.deepEqual(calls, ['原来的问题', '恢复后新提交的要求'])

  scope.stop()
})

test('多个引导逐轮发送，失败时保留完整文字和附件并阻止后续条目越过', async () => {
  const scope = effectScope()
  const busy = ref(true)
  const ready = ref(true)
  const calls: string[] = []
  let disposed = 0
  const queue = scope.run(() =>
    usePromptQueue({
      context: () => 'project:thread',
      ready: () => ready.value,
      busy: () => busy.value,
      canAutoSend: () => true,
      dispatch: async (entry) => {
        calls.push(entry.text)

        if (entry.text === '第二条\n保留文字') {
          return false
        }

        busy.value = true

        return true
      },
    }),
  )!
  const input = {
    context: 'project:thread',
    attachments: [],
    model: '',
    effort: '',
  }

  queue.enqueue({ ...input, text: '第一条' })

  queue.enqueue({
    ...input,
    text: '第二条\n保留文字',
    attachments: [
      {
        removed: false,
        source: { dispose: () => disposed++ },
      } as AttachmentDraft,
    ],
  })

  queue.enqueue({ ...input, text: '第三条' })

  busy.value = false

  await nextTick()

  await nextTick()

  assert.deepEqual(calls, ['第一条'])

  busy.value = false

  await nextTick()

  await nextTick()

  ready.value = false

  await nextTick()

  ready.value = true

  await nextTick()

  assert.deepEqual(calls, ['第一条', '第二条\n保留文字'])

  assert.equal(queue.current.value[0].status, 'error')

  assert.equal(queue.current.value[0].text, '第二条\n保留文字')

  assert.equal(queue.current.value[0].attachments.length, 1)

  assert.equal(disposed, 0)

  queue.clear()

  assert.equal(disposed, 1)

  scope.stop()
})
