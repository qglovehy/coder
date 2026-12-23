import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import test from 'node:test'
import ts from 'typescript'
import { nextTick } from 'vue'
import { viewportInsets } from '../src/services/viewport'
import { node, renderer } from './helpers/componentRenderer'

test('全屏窗口同时避让状态栏和底部手势区域', () => {
  assert.deepEqual(
    viewportInsets({
      screenHeight: 800,
      windowHeight: 800,
      screenTop: 0,
      statusBarHeight: 24,
      safeAreaInsets: { top: 24, bottom: 20 },
    }),
    { top: 24, bottom: 20, left: 0, right: 0 },
  )
})

test('原生窗口已经避让上下系统区域时，不重复添加安全区', () => {
  assert.deepEqual(
    viewportInsets({
      screenHeight: 800,
      windowHeight: 756,
      screenTop: 24,
      statusBarHeight: 24,
      safeAreaInsets: { top: 24, bottom: 20 },
    }),
    { top: 0, bottom: 0, left: 0, right: 0 },
  )
})

test('键盘压缩窗口后不再预留底部手势区域，横屏保留左右刘海避让', () => {
  assert.deepEqual(
    viewportInsets({
      screenHeight: 800,
      windowHeight: 500,
      screenTop: 0,
      statusBarHeight: 24,
      safeAreaInsets: { left: 44, right: 12, bottom: 20 },
    }),
    { top: 24, bottom: 0, left: 44, right: 12 },
  )
})

test('旧平台从 safeArea 推导安全区，普通桌面不产生额外间距', () => {
  assert.deepEqual(
    viewportInsets({
      screenHeight: 800,
      windowHeight: 800,
      safeArea: { top: 30, bottom: 775 },
    }),
    { top: 30, bottom: 25, left: 0, right: 0 },
  )

  assert.deepEqual(viewportInsets({ windowHeight: 900 }), {
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
  })
})

test('App 键盘事件晚于 resize 时，工作区保持正确高度直至窗口确实变化', async () => {
  const path = new URL('../src/composables/useFoldLayout.ts', import.meta.url)
  const require = createRequire(path)
  const {
    initPreContext,
    preJs,
  } = require('@dcloudio/uni-cli-shared/dist/preprocess')

  initPreContext('app')
  const source = ts.transpileModule(preJs(readFileSync(path, 'utf8')), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText
  type Dimensions = { windowWidth: number; windowHeight: number }
  let resize: ((value: { size: Dimensions }) => void) | undefined
  let keyboard: ((value: { height: number }) => void) | undefined
  let frame: (() => void) | undefined
  const exports = {} as typeof import('../src/composables/useFoldLayout')

  /** 执行一次窗口布局更新，消费当前帧回调。 */
  function flushFrame() {
    const callback = frame

    frame = undefined

    callback?.()
  }

  new Script(source).runInNewContext({
    exports,
    uni: {
      getWindowInfo: () => ({ windowWidth: 390, windowHeight: 780 }),
      onWindowResize: (callback: typeof resize) => {
        resize = callback
      },
      offWindowResize: () => {
        resize = undefined
      },
      onKeyboardHeightChange: (callback: typeof keyboard) => {
        keyboard = callback
      },
      offKeyboardHeightChange: () => {
        keyboard = undefined
      },
    },
    require: (name: string) => {
      if (name === '@dcloudio/uni-app') {
        return {
          /** 测试中跳过页面就绪回调。 */
          onReady() {},
          /** 测试中跳过页面显示回调。 */
          onShow() {},
        }
      }

      if (name === '../services/viewport') {
        return { viewportInsets }
      }

      if (name === '../services/platform') {
        return {
          scheduleFrame: (callback: () => void) => {
            frame = callback
          },
          /** 在同步视口测试中模拟取消动画帧。 */
          cancelFrame() {},
        }
      }

      return require(name)
    },
  })

  let layout!: ReturnType<typeof exports.useFoldLayout>
  const app = renderer().createApp({
    /** 在测试组件内初始化折叠屏布局。 */
    setup() {
      layout = exports.useFoldLayout()

      return () => null
    },
  })

  app.mount(node('root'))

  try {
    resize?.({ size: { windowWidth: 390, windowHeight: 490 } })

    flushFrame()

    assert.equal(layout.height.value, 490)

    // App 的窗口事件已给出键盘收缩后的尺寸，查询接口仍可能返回原高度。
    keyboard?.({ height: 290 })

    flushFrame()

    assert.equal(layout.height.value, 490)

    resize?.({ size: { windowWidth: 780, windowHeight: 390 } })

    flushFrame()

    await nextTick()

    assert.equal(layout.height.value, 390)

    assert.equal(layout.mode.value, 'medium')
  } finally {
    app.unmount()
  }
})
