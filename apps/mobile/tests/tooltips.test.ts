import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import ts from 'typescript'
import { tooltipPosition } from '../src/services/tooltips'

/** 创建浏览器替身，执行真实提示控制器并控制事件和计时器。 */
function fixture() {
  const timers = new Map<number, () => void>()
  const listeners = new Map<string, (event: Record<string, unknown>) => void>()
  let sequence = 0
  let mutation = () => {}
  let observing = false

  class Element {
    attributes = new Map<string, string>()
    style: Record<string, string> = {}
    textContent = ''
    id = ''
    className = ''
    isConnected = true
    offsetWidth = 150
    offsetHeight = 40
    focusVisible = true
    children: Element[] = []

    /** 读取元素属性。
     * @param name 属性名。
     */
    getAttribute(name: string) {
      return this.attributes.get(name) ?? null
    }

    /** 设置元素属性。
     * @param name 属性名。
     * @param value 属性值。
     */
    setAttribute(name: string, value: string) {
      this.attributes.set(name, value)
    }

    /** 删除指定属性。
     * @param name 属性名。
     */
    removeAttribute(name: string) {
      this.attributes.delete(name)
    }

    /** 返回此测试触发元素，提示本身不匹配选择器。 */
    closest() {
      return this.className.includes('app-tooltip') ? null : this
    }

    /** 模拟键盘聚焦可见性。 */
    matches() {
      return this.focusVisible
    }

    /** 模拟包含关系。
     * @param element 待检查元素。
     */
    contains(element: Element) {
      return element === this || this.children.includes(element)
    }

    /** 插入提示元素。
     * @param element 新增子元素。
     */
    append(element: Element) {
      element.isConnected = true

      this.children.push(element)
    }

    /** 标记提示已从文档移除。 */
    remove() {
      this.isConnected = false
    }

    /** 提供靠近右上角的触发元素。 */
    getBoundingClientRect() {
      return { left: 285, right: 315, top: 0, bottom: 25 }
    }
  }

  const body = new Element()
  const target = new Element()
  const binding = {
    addEventListener: (
      name: string,
      callback: (event: Record<string, unknown>) => void,
    ) => listeners.set(name, callback),
    removeEventListener: (name: string) => listeners.delete(name),
  }
  const page = {
    ...binding,
    body,
    documentElement: {
      clientWidth: 320,
      clientHeight: 240,
      dataset: { theme: 'dark' },
    },
    createElement: () => new Element(),
  }
  const view = {
    ...binding,
    setTimeout: (callback: () => void) => {
      timers.set(++sequence, callback)

      return sequence
    },
    clearTimeout: (id: number) => timers.delete(id),
  }
  const source = ts.transpileModule(
    readFileSync(
      new URL('../src/services/tooltips.ts', import.meta.url),
      'utf8',
    ),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText
  const module = {
    exports: {} as {
      installTooltips: (page: unknown, view: unknown) => () => void
    },
  }

  new Script(source).runInNewContext({
    module,
    exports: module.exports,
    Element,
    Node: Element,
    MutationObserver: class {
      /** 保存变动通知。
       * @param callback 文档发生变动后的处理。
       */
      constructor(callback: () => void) {
        mutation = callback
      }

      /** 标记观察已启动。 */
      observe() {
        observing = true
      }

      /** 标记观察已解除。 */
      disconnect() {
        observing = false
      }
    },
  })
  const stop = module.exports.installTooltips(page, view)

  return {
    target,
    timers,
    listeners,
    stop,
    tooltip: () => body.children.findLast((element) => element.isConnected),
    observing: () => observing,
    mutate: () => mutation(),
    theme: (theme: string) => {
      page.documentElement.dataset.theme = theme

      mutation()
    },
    event: (type: string, extra: Record<string, unknown> = {}) =>
      listeners.get(type)?.({
        type,
        target,
        pointerType: 'mouse',
        relatedTarget: null,
        ...extra,
      }),
    expire: () => {
      const callbacks = [...timers.values()]

      timers.clear()

      for (const callback of callbacks) {
        callback()
      }
    },
  }
}

test('提示避让左右边缘、底部及软键盘可见视口，不溢出窗口', () => {
  const viewport = { left: 0, top: 0, width: 320, height: 240 }

  assert.deepEqual(
    tooltipPosition(
      { left: 0, right: 24, top: 0, bottom: 24 },
      150,
      40,
      viewport,
    ),
    { left: 8, top: 32 },
  )

  assert.deepEqual(
    tooltipPosition(
      { left: 300, right: 320, top: 210, bottom: 240 },
      150,
      40,
      viewport,
    ),
    { left: 162, top: 162 },
  )

  assert.deepEqual(
    tooltipPosition({ left: 0, right: 24, top: 100, bottom: 124 }, 150, 80, {
      ...viewport,
      top: 100,
      height: 120,
    }),
    { left: 8, top: 132 },
  )
})

test('动态提示保留原有描述，支持悬停提示本身、Escape 关闭和元素卸载清理', () => {
  const app = fixture()

  app.target.setAttribute('data-tooltip', '电脑电量 59%')

  app.target.setAttribute('aria-describedby', 'existing-description')

  app.event('pointerover')

  assert.equal(app.tooltip(), undefined)

  app.expire()

  assert.equal(app.tooltip()?.textContent, '电脑电量 59%')

  assert.equal(app.tooltip()?.className, 'app-tooltip theme-dark')

  app.theme('light')

  assert.equal(app.tooltip()?.className, 'app-tooltip theme-light')

  assert.equal(app.tooltip()?.style.left, '162px')

  assert.equal(
    app.target.getAttribute('aria-describedby'),
    'existing-description coder-tooltip',
  )

  app.event('pointerout', { relatedTarget: app.tooltip() })

  assert.equal(app.timers.size, 0)

  app.target.setAttribute('data-tooltip', '电脑电量 60%')

  app.mutate()

  assert.equal(app.tooltip()?.textContent, '电脑电量 60%')

  app.event('keydown', { key: 'Escape' })

  assert.equal(app.tooltip(), undefined)

  assert.equal(app.observing(), false)

  assert.equal(
    app.target.getAttribute('aria-describedby'),
    'existing-description',
  )

  app.event('pointerover')

  app.expire()

  app.target.isConnected = false

  app.mutate()

  assert.equal(app.tooltip(), undefined)

  assert.equal(app.observing(), false)

  app.stop()

  assert.equal(app.listeners.size, 0)
})

test('键盘聚焦可显示按钮说明；触摸和鼠标点击聚焦不弹出提示，滚动取消待显示提示', () => {
  const app = fixture()

  app.target.setAttribute('aria-label', '打开设置')

  app.event('pointerover', { pointerType: 'touch' })

  assert.equal(app.timers.size, 0)

  app.target.focusVisible = false

  app.event('focusin')

  assert.equal(app.timers.size, 0)

  app.target.focusVisible = true

  app.event('focusin')

  app.expire()

  assert.equal(app.tooltip()?.textContent, '打开设置')

  app.event('scroll')

  assert.equal(app.tooltip(), undefined)

  app.event('pointerover')

  app.stop()

  app.expire()

  assert.equal(app.tooltip(), undefined)

  assert.equal(app.timers.size, 0)
})

test('富文本或新增控件的原生 title 在首次交互时接管，不出现双重提示', () => {
  const app = fixture()

  app.target.setAttribute('title', '完整文件路径')

  app.event('pointerover')

  assert.equal(app.target.getAttribute('title'), null)

  app.expire()

  assert.equal(app.tooltip()?.textContent, '完整文件路径')

  app.stop()
})
