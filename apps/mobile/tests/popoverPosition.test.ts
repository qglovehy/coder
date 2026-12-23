import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import ts from 'typescript'
import { h, nextTick, ref } from 'vue'
import { usePopoverPosition } from '../src/composables/usePopoverPosition'
import { find, node, renderer } from './helpers/componentRenderer'

test('弹层首次打开和重新打开时先脱离布局，单屏无需 resize 即可限制右边界', async () => {
  for (const width of [360, 500, 1128]) {
    for (const positioning of ['absolute', 'fixed'] as const) {
      const root = node('root')
      const visible = ref(false)
      const measuredPositions: unknown[] = []
      const originalUni = Object.getOwnPropertyDescriptor(globalThis, 'uni')
      const originalWindow = Object.getOwnPropertyDescriptor(
        globalThis,
        'window',
      )
      const originalDocument = Object.getOwnPropertyDescriptor(
        globalThis,
        'document',
      )
      const app = renderer().createApp({
        setup: () => {
          const position = usePopoverPosition(
            visible,
            240,
            'above',
            320,
            positioning,
          )

          return () =>
            h('view', { id: position.anchorId }, [
              h('button', '模型与强度'),
              visible.value
                ? h('panel', { style: position.style.value })
                : null,
            ])
        },
      })

      Object.defineProperty(globalThis, 'uni', {
        configurable: true,
        value: {
          getWindowInfo: () => ({ windowWidth: width, windowHeight: 740 }),
          onWindowResize: () => undefined,
          offWindowResize: () => undefined,
          onKeyboardHeightChange: () => undefined,
          offKeyboardHeightChange: () => undefined,
        },
      })

      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: { innerWidth: width, innerHeight: 740 },
      })

      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        value: {
          getElementById: () => ({
            getBoundingClientRect: () => {
              const style = find(root, 'panel')?.props.style as
                Record<string, string> | undefined

              measuredPositions.push(style?.position)

              // 模拟右对齐的工具栏：静态隐藏面板会把按钮容器撑宽并推向左侧。
              return {
                left:
                  style?.position === positioning ? width - 134 : width - 254,
                top: 648,
                bottom: 678,
              }
            },
          }),
        },
      })

      try {
        app.mount(root)

        for (let opening = 0; opening < 2; opening++) {
          visible.value = true

          await nextTick()

          await nextTick()

          await nextTick()

          const style = find(root, 'panel')!.props.style as Record<
            string,
            string
          >
          const left =
            parseFloat(style.left) +
            (positioning === 'absolute' ? width - 134 : 0)

          assert.equal(style.position, positioning)

          assert.equal(style.visibility, undefined)

          assert.ok(left >= 12)

          assert.ok(left + parseFloat(style.width) <= width - 12)

          visible.value = false

          await nextTick()
        }

        assert.deepEqual(measuredPositions, [positioning, positioning])
      } finally {
        app.unmount()

        for (const [key, descriptor] of [
          ['uni', originalUni],
          ['window', originalWindow],
          ['document', originalDocument],
        ] as const) {
          if (descriptor) {
            Object.defineProperty(globalThis, key, descriptor)
          } else {
            Reflect.deleteProperty(globalThis, key)
          }
        }
      }
    }
  }
})

for (const width of [360, 840, 1200]) {
  for (const failure of ['missing-callback', 'invalid-bounds', 'throws']) {
    test(`App ${width}px 测量${failure}仍显示可关闭弹层，关闭后忽略迟到结果`, async (context) => {
      context.mock.timers.enable({ apis: ['setTimeout'] })
      const path = new URL(
        '../src/composables/usePopoverPosition.ts',
        import.meta.url,
      )
      const require = createRequire(path)
      const {
        initPreContext,
        preJs,
      } = require('@dcloudio/uni-cli-shared/dist/preprocess')

      initPreContext('app')
      const javascript = ts.transpileModule(
        preJs(readFileSync(path, 'utf8'), path.pathname),
        {
          compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
          },
        },
      ).outputText
      let receive!: (results: unknown[]) => void
      let warnings = 0
      const query = {
        in: () => query,
        select: () => query,
        boundingClientRect: () => query,
        exec: (callback: typeof receive) => {
          receive = callback

          if (failure === 'throws') {
            throw new Error('isolated-native-query-failure')
          }

          if (failure === 'invalid-bounds') {
            callback([{ left: NaN, top: 0, bottom: 0 }])
          }
        },
      }
      const result = {
        exports: {} as { usePopoverPosition: typeof usePopoverPosition },
      }

      new Script(javascript).runInNewContext({
        require,
        exports: result.exports,
        module: result,
        setTimeout,
        clearTimeout,
        console: { warn: () => warnings++ },
        uni: {
          getWindowInfo: () => ({ windowWidth: width, windowHeight: 740 }),
          createSelectorQuery: () => query,
          onWindowResize: () => {},
          offWindowResize: () => {},
          onKeyboardHeightChange: () => {},
          offKeyboardHeightChange: () => {},
        },
      })
      const visible = ref(false)
      const root = node('root')
      const app = renderer().createApp({
        setup: () => {
          const position = result.exports.usePopoverPosition(
            visible,
            280,
            'above',
            360,
            'absolute',
          )

          return () => h('panel', { style: position.style.value })
        },
      })

      app.mount(root)

      try {
        visible.value = true

        await nextTick()

        await nextTick()

        await new Promise<void>((done) => setImmediate(done))

        assert.equal(typeof receive, 'function', 'App 测量分支实际执行')

        context.mock.timers.tick(151)

        await nextTick()
        const style = find(root, 'panel')!.props.style as Record<string, string>

        assert.equal(style.visibility, undefined)

        assert.equal(style.position, 'fixed')

        assert.ok(parseFloat(style.left) >= 12)

        assert.ok(
          parseFloat(style.left) + parseFloat(style.width) <= width - 12,
        )

        assert.equal(warnings, failure === 'throws' ? 1 : 0)

        visible.value = false

        await nextTick()

        receive([{ left: width - 32, top: 620, bottom: 652 }])

        context.mock.timers.tick(1000)

        await nextTick()

        assert.equal(find(root, 'panel')!.props.style, style)
      } finally {
        app.unmount()
      }
    })
  }
}
