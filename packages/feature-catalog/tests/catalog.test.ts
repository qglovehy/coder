import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createFeatureCatalog,
  FeatureError,
  type FeatureDefinition,
  type FeatureHost,
} from '../src/index'

const example = {
  id: 'demo.set',
  title: '调整样例',
  purpose: '设置测试值',
  scenario: '验证调用前的参数检查',
  effect: 'change',
  parameters: {
    mode: { type: 'string', enum: ['short', 'long'], description: '样式' },
    count: { type: 'number', minimum: 0, maximum: 10, description: '数量' },
    enabled: { type: 'boolean', description: '是否启用' },
    note: { type: 'string', optional: true, maxLength: 8, description: '备注' },
  },
  example: { mode: 'short', count: 1, enabled: false },
} as const
const request = () => ({ id: example.id, args: { ...example.example } })
const fixture = (overrides: Partial<FeatureHost> = {}) =>
  createFeatureCatalog({
    scope: () => 'A',
    allowed: () => true,
    confirm: async () => true,
    ...overrides,
  })

test('实例隔离，清单按用途和场景检索，只包含可序列化的公开元数据', async () => {
  const catalog = fixture()
  const other = fixture()
  const source = { ...example, privateData: '不得导出' }
  let calls = 0

  catalog.register(source, ({ mode, count, note, enabled }) => {
    const style: 'short' | 'long' = mode

    calls++

    return { style, count, enabled, note: note ?? '' }
  })

  source.privateData = 'secret'

  assert.deepEqual(other.list(), [])

  assert.equal(catalog.list('DEMO')[0].id, example.id)

  assert.equal(catalog.list('测试值').length, 1)

  assert.equal(catalog.list('参数检查').length, 1)

  assert.equal(catalog.list('调整').length, 1)

  assert.deepEqual(catalog.list('nothing'), [])
  const [record] = JSON.parse(JSON.stringify(catalog.list()))

  assert.deepEqual(record, example)
  const plan = catalog.prepare({ id: record.id, args: record.example })

  assert.equal(calls, 0)

  Object.assign(record.example, { count: 7 })

  assert.ok(Object.isFrozen(plan.call.args))

  assert.ok(Object.isFrozen(plan.definition.parameters.mode))

  const mode = plan.definition.parameters.mode

  assert.ok(mode.type === 'string' && Object.isFrozen(mode.enum))

  assert.deepEqual(await plan.execute(), {
    style: 'short',
    count: 1,
    enabled: false,
    note: '',
  })

  assert.equal(calls, 1)
})

test('只读操作不弹确认框，异步业务错误保持原样且不会自动重试', async () => {
  const catalog = fixture({
    confirm: async () => assert.fail('只读操作不应弹窗'),
  })
  const error = new Error('读取失败')

  catalog.register(
    { ...example, effect: 'read', parameters: {}, example: {} },
    async () => {
      throw error
    },
  )
  const plan = catalog.prepare({ id: example.id, args: {} })

  await assert.rejects(plan.execute(), error)

  await assert.rejects(plan.execute(), { code: 'consumed' })
})

test('缺少说明、无效约束、错误示例及重复注册均被拒绝', () => {
  const catalog = fixture()
  const field = example.parameters

  for (const change of [
    { id: 'bad id' },
    { purpose: ' ' },
    { example: {} },
    { effect: 'unknown' },
    { parameters: { '__proto__.x': field.count } },
    { parameters: { a: { ...field.note, maxLength: 0 } } },
    { parameters: { a: { ...field.note, enum: [] } } },
    { parameters: { a: { ...field.count, minimum: 11 } } },
    { parameters: { a: { type: 'unknown', description: '未知' } } },
  ]) {
    assert.throws(
      () =>
        catalog.register(
          { ...example, ...change } as FeatureDefinition,
          () => null,
        ),
      { code: 'invalid_definition' },
    )
  }

  assert.throws(() => catalog.register(example, null as never), {
    code: 'invalid_definition',
  })

  catalog.register(example, () => null)

  assert.throws(() => catalog.register(example, () => null), {
    code: 'duplicate',
  })

  assert.equal(catalog.list().length, 1)
})

test('拒绝伪造确认、未知功能、越界、错误类型、多余和缺失字段', () => {
  const catalog = fixture()

  catalog.register(example, () => assert.fail())

  for (const input of [
    null,
    [],
    {},
    { args: {}, id: 1 },
    { ...request(), confirmed: true },
    { id: 'constructor', args: {} },
    { id: example.id, args: [] },
    { id: example.id, args: {} },
    ...[
      { mode: 'invalid' },
      { count: '1' },
      { count: -1 },
      { count: 11 },
      { count: Infinity },
      { enabled: 0 },
      { note: ' ' },
      { note: '123456789' },
      { extra: true },
      JSON.parse('{"__proto__":true}'),
    ].map((change) => ({
      id: example.id,
      args: { ...example.example, ...change },
    })),
  ]) {
    assert.throws(() => catalog.prepare(input), FeatureError)
  }

  assert.equal(
    catalog.prepare({
      id: example.id,
      args: { ...example.example, note: '测试', count: 0 },
    }).call.args.count,
    0,
  )
})

test('无连接和无权限时隐藏，按目标检查权限', () => {
  for (const catalog of [
    fixture({ scope: () => null }),
    fixture({ allowed: () => false }),
  ]) {
    catalog.register(example, () => null)

    assert.deepEqual(catalog.list(), [])

    assert.throws(() => catalog.prepare(request()), { code: 'unavailable' })
  }
  const catalog = fixture({ allowed: (_, args) => !args || args.count === 0 })

  catalog.register(example, () => null)

  assert.throws(() => catalog.prepare(request()), { code: 'unavailable' })
})

test('危险操作由宿主确认，取消或重复点击均不执行', async () => {
  let confirmations = 0
  const catalog = fixture({
    confirm: async (def, call) => {
      assert.equal(def.effect, 'destructive')

      assert.deepEqual(call, request())

      confirmations++

      return false
    },
  })

  catalog.register({ ...example, effect: 'destructive' }, () => assert.fail())
  const plan = catalog.prepare(request())
  const results = await Promise.allSettled([plan.execute(), plan.execute()])

  assert.deepEqual(
    results.map((x) => x.status === 'rejected' && x.reason.code),
    ['cancelled', 'consumed'],
  )

  assert.equal(confirmations, 1)
})

test('确认期间切换工作区、撤权或替换入口，原操作都不会执行', async () => {
  for (const reason of ['scope', 'permission', 'replace']) {
    let scope = 'A'
    let allowed = true
    const catalog = fixture({ scope: () => scope, allowed: () => allowed })
    const remove = catalog.register(example, () => assert.fail())
    const pending = catalog.prepare(request()).execute()

    if (reason === 'scope') {
      scope = 'B'
    }

    if (reason === 'permission') {
      allowed = false
    }

    if (reason === 'replace') {
      remove()

      catalog.register(example, () => assert.fail())

      remove()

      assert.equal(catalog.list().length, 1)
    }

    await assert.rejects(pending, {
      code: reason === 'permission' ? 'unavailable' : 'stale',
    })
  }
})
