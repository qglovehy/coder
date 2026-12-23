import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import { compileStyle } from '@vue/compiler-sfc'
import { computed, shallowRef } from 'vue'
import MarkdownIt from 'markdown-it'
import ts from 'typescript'
import palette from '../src/styles/theme-palette.json'

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')

test('H5 编译后加载页在 body 上覆盖默认深色变量，浅色背景和文字不被页面样式覆盖', () => {
  const require = createRequire(import.meta.url)
  const {
    default: uniapp,
  } = require('@dcloudio/uni-cli-shared/dist/postcss/plugins/uniapp')
  const previousPlatform = process.env.UNI_PLATFORM

  process.env.UNI_PLATFORM = 'h5'

  try {
    const compiled = compileStyle({
      id: 'startup-theme-test',
      filename: 'theme.css',
      source: readFileSync(
        new URL('../src/styles/theme.css', import.meta.url),
        'utf8',
      ),
      postcssPlugins: [uniapp()],
    })

    assert.deepEqual(compiled.errors, [])
    const darkBody = new Map<string, string>()
    const lightBody = new Map<string, string>()

    compiled.rawResult!.root.walkRules((rule) => {
      const selectors = rule.selectors.map((selector) => selector.trim())
      const declarations = selectors.includes('body')
        ? darkBody
        : selectors.includes(":root[data-theme='light'] body")
          ? lightBody
          : null

      if (declarations) {
        rule.walkDecls((declaration) => {
          declarations.set(declaration.prop, declaration.value)
        })
      }
    })

    // uni-app 会把 page 的默认变量复制到 body，必须在同一元素覆盖才能正确继承。
    for (const token of [
      '--surface-canvas',
      '--neutral-e8',
      '--neutral-88',
    ] as const) {
      assert.equal(darkBody.get(token), palette.dark[token])

      assert.equal(
        lightBody.get(token),
        palette.light[token],
        token + ' 必须覆盖 body 默认深色',
      )
    }
  } finally {
    if (previousPlatform === undefined) {
      delete process.env.UNI_PLATFORM
    } else {
      process.env.UNI_PLATFORM = previousPlatform
    }
  }
})

test('全屏加载页首帧读取控制台主题，手动选择优先，系统模式跟随系统，损坏存储回退暗色', () => {
  const source = html.match(
    new RegExp('<script id="startup-mode">([\\s\\S]*?)<\\/script>'),
  )![1]

  for (const [saved, system, expected] of [
    ['light', true, 'light'],
    ['dark', false, 'dark'],
    ['system', true, 'dark'],
    ['system', false, 'light'],
    ['broken', false, 'dark'],
    [undefined, false, 'dark'],
  ] as const) {
    const document = { documentElement: { dataset: { theme: '' } }, cookie: '' }

    new Script(source).runInNewContext({
      document,
      localStorage: {
        getItem: () => JSON.stringify({ themeMode: saved }),
      },
      window: { matchMedia: () => ({ matches: system }) },
    })

    assert.equal(document.documentElement.dataset.theme, expected)

    assert.ok(document.cookie.startsWith('coder-theme='))
  }
  const document = { documentElement: { dataset: { theme: '' } }, cookie: '' }

  new Script(source).runInNewContext({
    document,
    localStorage: { getItem: () => '{broken' },
  })

  assert.equal(document.documentElement.dataset.theme, 'dark')
})

test('全屏加载首帧复用跨端口主题，兼容旧版存储且有效本地设置优先', () => {
  const source = html.match(
    new RegExp('<script id="startup-mode">([\\s\\S]*?)<\\/script>'),
  )![1]
  const legacy = JSON.stringify({
    type: 'string',
    data: JSON.stringify({ themeMode: 'light' }),
  })

  for (const [stored, cookie, system, expected] of [
    [null, 'coder-theme=light', true, 'light'],
    [null, 'other=1; coder-theme=dark; session=2', false, 'dark'],
    [null, 'coder-theme=system', false, 'light'],
    [null, 'coder-theme=system', true, 'dark'],
    ['{broken', 'coder-theme=light', true, 'light'],
    ['null', 'coder-theme=light', true, 'light'],
    ['{"themeMode":"invalid"}', 'coder-theme=light', true, 'light'],
    ['{"themeMode":"dark"}', 'coder-theme=light', false, 'dark'],
    ['{"themeMode":"light"}', 'coder-theme=dark', true, 'light'],
    [legacy, 'coder-theme=dark', true, 'light'],
    [null, 'coder-theme=invalid', false, 'dark'],
    [null, 'other-coder-theme=light', false, 'dark'],
  ] as const) {
    const document = { documentElement: { dataset: { theme: '' } }, cookie }

    new Script(source).runInNewContext({
      document,
      localStorage: { getItem: () => stored },
      window: { matchMedia: () => ({ matches: system }) },
    })

    assert.equal(
      document.documentElement.dataset.theme,
      expected,
      JSON.stringify({ stored, cookie, system }),
    )
  }
})

test('本地存储被禁用时仍从共享 Cookie 读取主题，Cookie 禁用时仍读取本地主题', () => {
  const source = html.match(
    new RegExp('<script id="startup-mode">([\\s\\S]*?)<\\/script>'),
  )![1]
  const document = {
    documentElement: { dataset: { theme: '' } },
    cookie: 'coder-theme=light',
  }

  new Script(source).runInNewContext({
    document,
    localStorage: {
      getItem: () => {
        throw new Error('Storage disabled')
      },
    },
  })

  assert.equal(document.documentElement.dataset.theme, 'light')

  Object.defineProperty(document, 'cookie', {
    get: () => {
      throw new Error('Cookie disabled')
    },
    set: () => {
      throw new Error('Cookie disabled')
    },
  })

  new Script(source).runInNewContext({
    document,
    localStorage: { getItem: () => '{"themeMode":"light"}' },
  })

  assert.equal(document.documentElement.dataset.theme, 'light')
})

/** 执行实际入口脚本与页面生命周期，隔离浏览器绘制及原生平台条件编译。
 * @param platform H5 或原生 App 的预处理目标。
 * @param reducedMotion 是否启用系统减少动态效果偏好。
 * @param hidden 窗口在页面挂载前是否已经隐藏。
 */
function fixture(platform = 'h5', reducedMotion = false, hidden = false) {
  const listeners = new Map<string, () => void>()
  const frames = new Map<number, () => void>()
  const timers = new Map<number, () => void>()
  const transitions = new Map<
    string,
    (event: { target: unknown; propertyName: string }) => void
  >()
  const classes = new Set<string>()
  const attributes: Record<string, string> = {}
  const elements = {
    'startup-cover': {
      removed: false,
      inert: false,
      dataset: {} as { state?: string },
      classList: { add: (name: string) => classes.add(name) },
      setAttribute: (name: string, value: string) => {
        attributes[name] = value
      },
      addEventListener: (
        name: string,
        callback: (event: { target: unknown; propertyName: string }) => void,
      ) => transitions.set(name, callback),
      removeEventListener: (name: string) => transitions.delete(name),
      remove: () => {
        elements['startup-cover'].removed = true
      },
    },
    'startup-detail': { textContent: '正在完成最后准备…' },
  }
  let ready: (() => Promise<void>) | undefined
  let dispose: (() => void) | undefined
  let sequence = 0
  const globals = {
    document: {
      hidden,
      getElementById: (id: string) =>
        id === 'startup-cover' && elements['startup-cover'].removed
          ? null
          : elements[id as keyof typeof elements],
    },
    window: {
      addEventListener: (name: string, listener: () => void) =>
        listeners.set(name, listener),
      removeEventListener: (name: string) => listeners.delete(name),
      dispatchEvent: (event: Event) => listeners.get(event.type)?.(),
      matchMedia: () => ({ matches: reducedMotion }),
    },
    Event,
    requestAnimationFrame: (callback: () => void) => {
      frames.set(++sequence, callback)

      return sequence
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    setTimeout: (callback: () => void) => {
      timers.set(++sequence, callback)

      return sequence
    },
    clearTimeout: (id: number) => timers.delete(id),
  }
  const bootstrap = html.match(
    new RegExp('<script>\\s*([\\s\\S]*?)<\\/script>'),
  )![1]

  new Script(bootstrap).runInNewContext(globals)
  const path = new URL('../src/composables/useStartupCover.ts', import.meta.url)
  const require = createRequire(path)
  const {
    initPreContext,
    preJs,
  } = require('@dcloudio/uni-cli-shared/dist/preprocess')

  initPreContext(platform)
  const source = ts.transpileModule(preJs(readFileSync(path, 'utf8')), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  const module = { exports: {} as { useStartupCover: () => void } }

  new Script(source).runInNewContext({
    ...globals,
    module,
    exports: module.exports,
    require: (id: string) =>
      id === 'vue'
        ? {
            nextTick: async () => {},
            onMounted: (callback: () => Promise<void>) => {
              ready = callback
            },
            onBeforeUnmount: (callback: () => void) => {
              dispose = callback
            },
          }
        : {},
  })

  module.exports.useStartupCover()

  return {
    elements,
    listeners,
    frames,
    timers,
    transitions,
    classes,
    attributes,
    ready: () => ready?.(),
    dispose: () => dispose?.(),
    transition: (
      target: unknown = elements['startup-cover'],
      propertyName = 'opacity',
    ) => transitions.get('transitionend')?.({ target, propertyName }),
    expire: () => {
      const pending = [...timers.values()]

      timers.clear()

      for (const callback of pending) {
        callback()
      }
    },
    paint: () => {
      const pending = [...frames.entries()]

      frames.clear()

      for (const [, callback] of pending) {
        callback()
      }
    },
  }
}

test('入口先显示启动内容，完成绘制后淡出，仅自身透明度过渡结束时移除遮罩', async () => {
  assert.ok(
    html.indexOf('id="startup-theme"') < html.indexOf('src="/src/main.ts"'),
  )

  assert.ok(html.indexOf('id="startup-cover"') < html.indexOf('id="app"'))

  assert.match(html, new RegExp('html,\\s*body\\s*\\{[^}]*background:'))
  const app = fixture()

  assert.equal(app.elements['startup-cover'].removed, false)

  await app.ready()

  assert.equal(app.elements['startup-cover'].removed, false)

  app.paint()

  assert.equal(app.elements['startup-cover'].removed, false)

  app.paint()

  assert.equal(app.elements['startup-cover'].removed, false)

  assert.equal(app.classes.has('leaving'), true)

  assert.equal(app.attributes['aria-hidden'], 'true')

  assert.equal(app.attributes['aria-busy'], 'false')

  assert.equal(app.elements['startup-cover'].inert, true)

  assert.equal(app.listeners.has('error'), false)

  assert.equal(app.listeners.has('unhandledrejection'), false)

  app.transition({}, 'opacity')

  app.transition(app.elements['startup-cover'], 'transform')

  assert.equal(app.elements['startup-cover'].removed, false)

  app.transition()

  assert.equal(app.elements['startup-cover'].removed, true)

  assert.equal(app.timers.size, 0)

  assert.equal(app.transitions.size, 0)
})

test('浏览器未触发过渡结束时兜底移除遮罩，不留下定时器和监听器', async () => {
  const app = fixture()

  await app.ready()

  app.paint()

  app.paint()

  assert.equal(app.timers.size, 1)

  app.expire()

  assert.equal(app.elements['startup-cover'].removed, true)

  assert.equal(app.timers.size, 0)

  assert.equal(app.transitions.size, 0)
})

test('减少动态效果时绘制后立即移除遮罩，不增加动画等待', async () => {
  const app = fixture('h5', true)

  await app.ready()

  app.paint()

  app.paint()

  assert.equal(app.elements['startup-cover'].removed, true)

  assert.equal(app.classes.has('leaving'), false)

  assert.equal(app.timers.size, 0)
})

test('后台窗口和暂停绘制的窗口都能在页面挂载后移除遮罩', async () => {
  const hidden = fixture('h5', true, true)

  await hidden.ready()

  assert.equal(hidden.elements['startup-cover'].removed, true)

  assert.equal(hidden.frames.size, 0)

  const paused = fixture('h5', true)

  await paused.ready()

  assert.equal(paused.elements['startup-cover'].removed, false)

  paused.expire()

  assert.equal(paused.elements['startup-cover'].removed, true)

  assert.equal(paused.frames.size, 0)
})

test('页面卸载取消迟到的揭幕操作，原生平台不注册浏览器生命周期', async () => {
  const app = fixture()

  await app.ready()

  app.paint()

  app.dispose()

  app.paint()

  assert.equal(app.elements['startup-cover'].removed, false)

  assert.equal(app.frames.size, 0)
  const native = fixture('app')

  assert.equal(native.ready(), undefined)

  assert.equal(native.frames.size, 0)
})

test('入口脚本加载失败时显示错误，并停止慢加载计时', () => {
  const app = fixture()

  app.listeners.get('error')!()

  assert.equal(app.elements['startup-detail'].textContent, '工作台加载失败。')

  assert.equal(app.elements['startup-cover'].removed, false)

  assert.equal(app.elements['startup-cover'].dataset.state, 'failed')

  assert.equal(app.attributes['aria-busy'], 'false')

  assert.equal(app.timers.size, 0)
})

test('启动较慢时提示继续等待，后来成功挂载仍能正常进入工作台', async () => {
  const app = fixture('h5', true)

  app.expire()

  assert.equal(app.elements['startup-cover'].removed, false)

  assert.equal(app.elements['startup-cover'].dataset.state, 'slow')

  assert.equal(
    app.elements['startup-detail'].textContent,
    '工作台加载时间较长，请继续等待。',
  )

  await app.ready()

  app.paint()

  app.paint()

  assert.equal(app.elements['startup-cover'].removed, true)

  assert.equal(app.timers.size, 0)
})

test('H5 只在渲染第一条完整公式时加载引擎，原文随后自动更新为公式', async () => {
  const path = new URL('../src/services/markdownMath.ts', import.meta.url)
  const dependency = createRequire(path)
  const { initPreContext, preJs } = dependency(
    '@dcloudio/uni-cli-shared/dist/preprocess',
  )

  initPreContext('h5')
  const source = ts.transpileModule(preJs(readFileSync(path, 'utf8')), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2019,
    },
  }).outputText
  const exports = {} as typeof import('../src/services/markdownMath')
  let loads = 0

  new Script(source).runInNewContext({
    exports,
    require: (id: string) => {
      if (id === 'vue') {
        return { shallowRef }
      }

      assert.equal(id, './mathSvg')

      loads++

      return { formulaSvg: () => '<svg></svg>' }
    },
  })
  const markdown = new MarkdownIt()

  exports.installMarkdownMath(markdown)

  assert.match(markdown.render('普通回复和 `$x$` 代码'), new RegExp('<code>'))

  assert.equal(loads, 0)
  const formula = computed(() => markdown.render('公式 $x+y$ 和 $y+z$'))

  assert.match(formula.value, new RegExp('message-math-source'))

  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(loads, 1)

  assert.match(formula.value, new RegExp('role="math"'))
})

test('加载页暗色主题用白光，浅色主题用黑光，保留描线动画和最后准备文案', () => {
  const svg = readFileSync(
    new URL('../src/static/coder-logo.svg', import.meta.url),
    'utf8',
  )
  const cover = html.slice(
    html.indexOf('id="startup-cover"'),
    html.indexOf('<div id="app"'),
  )

  assert.match(
    cover,
    new RegExp(
      'class="startup-logo"[^>]*src="\\.\\/static\\/coder-logo\\.svg"',
    ),
  )

  assert.doesNotMatch(cover, new RegExp('startup-dots|<strong>|正在进入工作台'))

  assert.doesNotMatch(cover, new RegExp('<button\\b'))

  assert.match(
    cover,
    new RegExp('id="startup-detail">正在完成最后准备…<\\/span>'),
  )

  assert.match(
    html,
    new RegExp(
      '\\.startup-logo \\{[^}]*filter: brightness\\(0\\) invert\\(1\\)',
    ),
  )

  assert.match(
    html,
    new RegExp(
      ":root\\[data-theme='light'\\] \\.startup-logo \\{[^}]*filter: brightness\\(0\\);",
    ),
  )

  assert.match(svg, new RegExp('stroke="#559ee8"'))

  assert.match(svg, new RegExp('flood-color="#28aaff"'))

  assert.match(html, new RegExp('width: min\\(224px, 56vw, 56vh\\)'))

  assert.match(
    svg,
    new RegExp('cubic-bezier\\(\\.12, \\.72, \\.88, \\.28\\) infinite'),
  )

  assert.match(svg, new RegExp('stroke-dashoffset: 1'))

  assert.match(svg, new RegExp('stroke-dashoffset: 0'))

  assert.match(svg, new RegExp('prefers-reduced-motion: reduce'))

  assert.match(svg, new RegExp('filter="url\\(#edge-glow\\)"'))

  assert.match(
    svg,
    new RegExp('<feGaussianBlur in="SourceAlpha" stdDeviation="2"'),
  )

  assert.match(
    svg,
    new RegExp('<feGaussianBlur in="SourceAlpha" stdDeviation="5"'),
  )

  assert.match(svg, new RegExp('<feMergeNode in="near-glow"'))

  assert.match(svg, new RegExp('<feMergeNode in="far-glow"'))

  assert.match(
    svg,
    new RegExp(
      '\\.trace \\{ animation: none; stroke-dashoffset: 0; opacity: 1; \\}',
    ),
  )

  assert.doesNotMatch(
    svg,
    new RegExp('<script|<image|https?:\\/\\/(?!www\\.w3\\.org)'),
  )
  const app = fixture()

  assert.equal(app.elements['startup-detail'].textContent, '正在完成最后准备…')
})
