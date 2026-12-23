import assert from 'node:assert/strict'
import test from 'node:test'
import { inputAnswers, inputRequest } from '../src/services/UserInput'

test('提问校验保留字段规范并拒绝缺失、超量和重复标识', () => {
  const request = inputRequest('7', {
    threadId: 'thread',
    turnId: 'turn',
    itemId: 'item',
    questions: [
      {
        id: 'q1',
        header: '环境',
        question: '部署到哪里？',
        options: [{ label: '测试', description: '测试环境' }],
        isOther: true,
        multiSelect: false,
      },
      {
        id: 'q2',
        header: '口令',
        question: '密码是多少？',
        isSecret: true,
        multiSelect: true,
      },
    ],
  })

  assert.equal(request.id, '7')

  assert.equal(request.threadId, 'thread')

  assert.equal(request.turnId, 'turn')

  assert.equal(request.itemId, 'item')

  assert.deepEqual(request.questions, [
    {
      id: 'q1',
      header: '环境',
      question: '部署到哪里？',
      options: [{ label: '测试', description: '测试环境' }],
      isOther: true,
      isSecret: false,
    },
    {
      id: 'q2',
      header: '口令',
      question: '密码是多少？',
      options: undefined,
      isOther: false,
      isSecret: true,
      multiSelect: true,
    },
  ])

  for (const payload of [
    { threadId: '', turnId: 'turn', itemId: 'item', questions: [{}] },
    { threadId: 'thread', turnId: '', itemId: 'item', questions: [{}] },
    { threadId: 'thread', turnId: 'turn', itemId: '', questions: [{}] },
    { threadId: 'thread', turnId: 'turn', itemId: 'item', questions: [] },
    { threadId: 'thread', turnId: 'turn', itemId: 'item', questions: 'x' },
    {
      threadId: 'thread',
      turnId: 'turn',
      itemId: 'item',
      questions: Array.from({ length: 11 }, (_, index) => ({
        id: 'q' + index,
        header: 'h',
        question: 'q',
      })),
    },
  ]) {
    assert.throws(
      () =>
        inputRequest(
          '1',
          payload as {
            threadId: string
            turnId: string
            itemId: string
            questions: unknown
          },
        ),
      new RegExp('提问格式无效'),
    )
  }

  assert.throws(
    () =>
      inputRequest('1', {
        threadId: 'thread',
        turnId: 'turn',
        itemId: 'item',
        questions: [
          { id: 'q1', header: 'h', question: 'q' },
          { id: 'q1', header: 'h', question: 'q' },
        ],
      }),
    new RegExp('问题标识或内容无效'),
  )
})

test('提问选项必须是带标签和说明的数组且不超过三十个', () => {
  const base = { threadId: 'thread', turnId: 'turn', itemId: 'item' }

  for (const options of [
    'not-array',
    [{ label: '', description: 'd' }],
    [{ label: 'l' }],
    [{ label: 'l', description: 1 }],
    Array.from({ length: 31 }, (_, index) => ({
      label: 'l' + index,
      description: 'd',
    })),
  ]) {
    assert.throws(
      () =>
        inputRequest('1', {
          ...base,
          questions: [{ id: 'q1', header: 'h', question: 'q', options }],
        }),
      new RegExp('问题选项无效'),
    )
  }

  const request = inputRequest('1', {
    ...base,
    questions: [{ id: 'q1', header: 'h', question: 'q', options: null }],
  })

  assert.equal(request.questions[0].options, null)
})

test('回答必须覆盖全部问题，单选至多一答且拒绝重复或空白文本', () => {
  const request = inputRequest('1', {
    threadId: 'thread',
    turnId: 'turn',
    itemId: 'item',
    questions: [
      { id: 'q1', header: 'h', question: 'q' },
      { id: 'q2', header: 'h', question: 'q', multiSelect: true },
    ],
  })

  for (const input of [null, 'text', ['q1'], {}]) {
    assert.throws(
      () => inputAnswers(request, input),
      new RegExp('请选择|请完成所有问题'),
    )
  }

  assert.throws(
    () => inputAnswers(request, { q1: { answers: ['a'] } }),
    new RegExp('请完成所有问题'),
  )

  assert.throws(
    () =>
      inputAnswers(request, {
        q1: { answers: ['a', 'b'] },
        q2: { answers: ['c'] },
      }),
    new RegExp('请完成所有问题'),
  )

  assert.throws(
    () =>
      inputAnswers(request, {
        q1: { answers: ['a'] },
        q2: { answers: ['c', 'c'] },
      }),
    new RegExp('请完成所有问题'),
  )

  assert.throws(
    () =>
      inputAnswers(request, {
        q1: { answers: ['  '] },
        q2: { answers: ['c'] },
      }),
    new RegExp('请完成所有问题'),
  )

  assert.throws(
    () =>
      inputAnswers(request, {
        q1: { answers: ['x'.repeat(10001)] },
        q2: { answers: ['c'] },
      }),
    new RegExp('请完成所有问题'),
  )

  assert.throws(
    () =>
      inputAnswers(request, {
        q1: { answers: ['a'] },
        q2: { answers: Array.from({ length: 31 }, (_, i) => 'a' + i) },
      }),
    new RegExp('请完成所有问题'),
  )

  const source = {
    q1: { answers: ['a'] },
    q2: { answers: ['c', 'd'] },
  }
  const result = inputAnswers(request, source)

  assert.deepEqual(
    { ...result },
    { q1: { answers: ['a'] }, q2: { answers: ['c', 'd'] } },
  )

  source.q2.answers.push('e')

  assert.deepEqual(result.q2.answers, ['c', 'd'])
})

test('问题、选项、答案数量和文本长度允许恰好达到上限', () => {
  const request = inputRequest('limits', {
    threadId: 'thread',
    turnId: 'turn',
    itemId: 'item',
    questions: Array.from({ length: 10 }, (_, index) => ({
      id: 'q' + index,
      header: '边界',
      question: '请选择',
      multiSelect: index === 0,
      options: Array.from({ length: 30 }, (_, option) => ({
        label: '选项' + option,
        description: '',
      })),
    })),
  })
  const input = Object.fromEntries(
    request.questions.map((question, index) => [
      question.id,
      {
        answers:
          index === 0
            ? question.options!.map((option) => option.label)
            : ['x'.repeat(10000)],
      },
    ]),
  )

  assert.equal(request.questions.length, 10)

  assert.equal(request.questions[0].options?.length, 30)

  assert.deepEqual({ ...inputAnswers(request, input) }, input)
})

test('显式跳过保留每道题的空答案数组，同时拒绝未知问题替代或多余问题', () => {
  const request = inputRequest('skip', {
    threadId: 'thread',
    turnId: 'turn',
    itemId: 'item',
    questions: [
      { id: 'single', header: '单选', question: '请选择' },
      { id: 'multiple', header: '多选', question: '请选择', multiSelect: true },
    ],
  })
  const skipped = { single: { answers: [] }, multiple: { answers: [] } }

  assert.deepEqual({ ...inputAnswers(request, skipped) }, skipped)

  assert.throws(
    () =>
      inputAnswers(request, {
        single: { answers: ['a'] },
        unknown: { answers: ['b'] },
      }),
    new RegExp('请完成所有问题'),
  )

  assert.throws(
    () => inputAnswers(request, { ...skipped, extra: { answers: ['a'] } }),
    new RegExp('请完成所有问题'),
  )
})
