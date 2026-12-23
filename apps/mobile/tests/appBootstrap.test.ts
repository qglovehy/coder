import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import { h, nextTick, ref } from 'vue'
import * as Pinia from 'pinia'
import ts from 'typescript'
import { createApplicationPinia } from '../src/store'
import { useWorkspaceStore } from '../src/store/workspace'
import { useThreadStore } from '../src/store/thread'
import { find, node, renderer } from './helpers/componentRenderer'

test('App 缺少 Intl 时能加载混排模块并正确显示分配合计', () => {
  const path = new URL(
    '../../../packages/mixed-answer/src/mixedAnswerMarkdown.ts',
    import.meta.url,
  )
  const compiled = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2019,
    },
  }).outputText
  const script = new Script(compiled)

  const unavailable = {
    /** 读取格式化 API 时模拟旧 App 的兼容错误。 */
    get NumberFormat() {
      throw new Error('数字格式化 API 不可用')
    },
  }

  for (const intl of [undefined, unavailable, Intl]) {
    const exports = {} as typeof import('@coder/mixed-answer/source')

    script.runInNewContext({
      exports,
      Intl: intl,
      require: createRequire(path),
    })

    assert.equal(exports.mixedAllocationValue(0.1 + 0.2, '小时'), '0.3 小时')

    assert.equal(exports.mixedAllocationValue(0, null), '0')

    assert.equal(exports.mixedAllocationValue(1234.56, null), '1,234.56')

    assert.equal(exports.formatDecimal(999.995, 2, 2), '1,000.00')

    assert.equal(exports.formatDecimal(-1.005, 2, 2), '-1.01')

    assert.equal(exports.formatDecimal(1e-7), '0.0000001')

    assert.equal(exports.formatDecimal(1e21), '1,000,000,000,000,000,000,000')

    assert.equal(exports.formatDecimal(0.1234505, 0, 6), '0.123451')
  }
})

test('App 入口返回同一 Pinia 运行时，原生启动注册后本地弹窗和会话状态持续驱动视图', async () => {
  const path = new URL('../src/main.ts', import.meta.url)
  const require = createRequire(path)
  const logged: string[] = []
  const forwarded: unknown[] = []
  const compiled = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  const component = {
    setup: () => {
      const workspace = useWorkspaceStore()
      const threads = useThreadStore()
      const settings = ref(false)

      return () =>
        h('view', [
          h('button', {
            'aria-label': '抽屉',
            onClick: () =>
              (workspace.sidebarVisible = !workspace.sidebarVisible),
          }),
          h('button', {
            'aria-label': '设置',
            onClick: () => (settings.value = !settings.value),
          }),
          h('button', {
            'aria-label': '会话',
            onClick: () =>
              (threads.current = {
                id: 'thread',
                projectId: 'project',
                name: '已读取会话',
                updatedAt: 1,
                turns: [],
              }),
          }),
          workspace.sidebarVisible ? h('drawer') : null,
          settings.value ? h('dialog') : null,
          h('text', threads.current?.name || '未选择会话'),
        ])
    },
  }
  const result = {
    exports: {} as {
      createApp: () => {
        app: ReturnType<ReturnType<typeof renderer>['createApp']>
        Pinia: typeof Pinia
      }
    },
  }

  new Script(compiled).runInNewContext({
    exports: result.exports,
    module: result,
    require: (id: string) => {
      if (id === 'vue') {
        return {
          createSSRApp: (app: typeof component) => {
            const instance = renderer().createApp(app)

            instance.config.errorHandler = (error) => forwarded.push(error)

            return instance
          },
        }
      }

      if (id === './App.vue') {
        return { default: component }
      }

      if (id === './store') {
        return { createApplicationPinia }
      }

      if (id === './services/activityLog') {
        return { recordActivity: (event: string) => logged.push(event) }
      }

      return require(id)
    },
  })
  const created = result.exports.createApp()
  const nativeRuntime = { Pinia: created.Pinia }
  const failure = new Error('isolated Vue error')

  created.app.config.errorHandler!(failure, null, 'component event')

  assert.deepEqual(logged, ['client.vue_error'])

  assert.deepEqual(forwarded, [failure])

  assert.equal(nativeRuntime.Pinia?.defineStore, Pinia.defineStore)

  assert.equal(
    nativeRuntime.Pinia.getActivePinia(),
    created.app.config.globalProperties.$pinia,
  )
  const root = node('root')

  created.app.mount(root)

  try {
    for (const label of ['抽屉', '设置', '会话']) {
      const button = find(root, (entry) => entry.props['aria-label'] === label)!

      ;(button.props.onClick as () => void)()

      await nextTick()
    }

    assert.ok(find(root, 'drawer'))

    assert.ok(find(root, 'dialog'))

    assert.ok(find(root, (entry) => entry.text === '已读取会话'))
  } finally {
    created.app.unmount()
  }
})
