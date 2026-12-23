import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import { compileStyle, parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import { createPinia, setActivePinia } from 'pinia'
import { createSSRApp, h, nextTick } from 'vue'
import { node, renderer } from './helpers/componentRenderer'
import { useTheme } from '../src/composables/useTheme'
import { usePreferencesStore } from '../src/store/preferences'
import {
  normalizePreferences,
  persistPreferences,
} from '../src/plugins/persist'
import {
  normalizeThemeColor,
  normalizeThemeMode,
  resolveTheme,
  themeAccent,
  themeValue,
} from '../src/services/theme'
import type { ThemeMode, ThemeName } from '../src/services/theme'
import palette from '../src/styles/theme-palette.json'

test('旧偏好默认暗色，手动主题忽略系统变化，系统模式接受有效事件且共享状态', () => {
  setActivePinia(createPinia())
  const theme = useTheme()
  const another = useTheme()

  theme.updateSystemTheme('light')

  assert.equal(theme.name.value, 'dark')

  assert.equal(normalizeThemeMode('broken'), 'dark')

  assert.equal(normalizePreferences({}).themeMode, 'dark')

  assert.equal(normalizePreferences({}).themeColor, 'default')

  assert.equal(normalizeThemeColor('broken'), 'default')

  theme.setMode('system')

  assert.equal(theme.name.value, 'light')

  theme.updateSystemTheme('unavailable')

  assert.equal(theme.name.value, 'light')

  theme.setMode('light')

  theme.updateSystemTheme('dark')

  assert.equal(another.name.value, 'light')

  theme.setMode('system')

  assert.equal(theme.className.value, 'theme-dark')

  assert.equal(resolveTheme('system', undefined), 'dark')

  assert.equal(
    theme.value('--attachment-background'),
    palette.dark['--surface-raised'],
  )
})

test('全能模式特效兼容旧开关，新选择优先，异常值回到默认', () => {
  assert.equal(normalizePreferences({}).workspaceEffect, 'default')

  assert.equal(
    normalizePreferences({ brightGlassEnabled: false }).workspaceEffect,
    'default',
  )

  assert.equal(
    normalizePreferences({ brightGlassEnabled: true }).workspaceEffect,
    'bright',
  )

  assert.equal(
    normalizePreferences({ brightGlassEnabled: 'true' }).workspaceEffect,
    'default',
  )

  assert.equal(
    normalizePreferences({ workspaceEffect: 'unknown' }).workspaceEffect,
    'default',
  )

  for (const workspaceEffect of ['default', 'bright', 'glass', 'crystal']) {
    const restored = normalizePreferences({
      workspaceEffect,
      brightGlassEnabled: true,
    })

    assert.equal(restored.workspaceEffect, workspaceEffect)
  }
})

test('主题偏好保存及重建 Pinia 后恢复，系统事件不产生额外磁盘写入', () => {
  const storage = new Map<string, string>()
  let writes = 0

  Object.assign(globalThis, {
    uni: {
      getStorageSync: (key: string) => storage.get(key),
      setStorageSync: (key: string, value: string) => {
        writes++

        storage.set(key, value)
      },
    },
  })
  const pinia = createPinia().use(persistPreferences)

  createSSRApp({}).use(pinia)

  setActivePinia(pinia)
  const theme = useTheme()

  assert.equal(usePreferencesStore().workspaceEffect, 'default')

  usePreferencesStore().workspaceEffect = 'glass'

  theme.setMode('light')

  theme.setColor('rose')
  const savedWrites = writes

  theme.updateSystemTheme('light')

  theme.updateSystemTheme('dark')

  assert.equal(writes, savedWrites)
  const restored = createPinia().use(persistPreferences)

  createSSRApp({}).use(restored)

  setActivePinia(restored)

  assert.equal(usePreferencesStore().themeMode, 'light')

  assert.equal(usePreferencesStore().workspaceEffect, 'glass')

  assert.equal(useTheme().name.value, 'light')

  assert.equal(useTheme().color.value, 'rose')
})

/** 计算不透明十六进制颜色的相对亮度。
 * @param value 调色板中的三位或六位十六进制颜色。
 */
function luminance(value: string) {
  const hex =
    value.length === 4
      ? value.slice(1).replace(new RegExp('.', 'g'), '$&$&')
      : value.slice(1)
  const channels = [0, 2, 4].map((offset) => {
    const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255

    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4
  })

  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
}

test('新增主题色在全能模式的状态文字、角标和强调色按钮上达到 4.5 对比度', () => {
  for (const color of ['coral', 'rose', 'olive', 'slate'] as const) {
    assert.equal(normalizeThemeColor(color), color)

    assert.notEqual(themeAccent('dark', color), themeAccent('light', color))

    for (const name of ['dark', 'light'] as const) {
      const accent = luminance(themeAccent(name, color))

      for (const token of [
        '--surface-canvas',
        '--surface-raised',
        '--control-accent-foreground',
      ] as const) {
        const surface = luminance(themeValue(name, token))
        const contrast =
          (Math.max(accent, surface) + 0.05) /
          (Math.min(accent, surface) + 0.05)

        assert.ok(contrast >= 4.5, `${color} ${name} ${token}`)
      }
    }
  }
})

test('邮箱提醒复选框在明暗主题下勾选对比度至少 4.5，未选中边框至少 3', () => {
  const file = new URL(
    '../src/pages/workspace/components/settings/MailConfigurationDialog.vue',
    import.meta.url,
  )
  const { descriptor } = parse(readFileSync(file, 'utf8'))
  const style = compileStyle({
    source: descriptor.styles[0].content,
    filename: file.pathname,
    id: 'mail-theme-test',
    preprocessLang: 'scss',
  })

  assert.deepEqual(style.errors, [])
  const declarations = new Map<string, Map<string, string>>()

  style.rawResult!.root.walkRules((rule) => {
    const values = new Map<string, string>()

    rule.walkDecls((item) => {
      values.set(item.prop, item.value)
    })

    declarations.set(rule.selector, values)
  })
  const selected = declarations.get('.mail-checkbox.checked')!
  const unchecked = declarations.get('.mail-checkbox')!

  for (const name of ['dark', 'light'] as const) {
    const colors = [
      selected.get('color')!,
      selected.get('background')!,
      unchecked.get('border')!,
    ].map((value) => {
      const token = new RegExp('var\\((--[\\w-]+)\\)').exec(value)![1]

      return luminance(themeValue(name, token))
    })
    const selectedColors = colors.slice(0, 2).sort((a, b) => b - a)

    assert.ok(
      (selectedColors[0] + 0.05) / (selectedColors[1] + 0.05) >= 4.5,
      name + ' 勾选图形必须清晰可见',
    )
    const edgeColors = [
      colors[2],
      luminance(themeValue(name, '--surface-panel')),
    ].sort((a, b) => b - a)

    assert.ok(
      (edgeColors[0] + 0.05) / (edgeColors[1] + 0.05) >= 3,
      name + ' 未选中边框必须清晰可见',
    )
  }
})

test('两套主题变量完整，主要文字和提示对比度至少 4.5，浅色额度保持可辨认', () => {
  assert.deepEqual(
    Object.keys(palette.dark).sort(),
    Object.keys(palette.light).sort(),
  )

  for (const name of ['dark', 'light'] as const) {
    const pairs = [
      ['--neutral-e8', '--surface-canvas'],
      ['--neutral-e8', '--surface-composer'],
      ['--neutral-ff', '--surface-sidebar'],
      ['--neutral-ff', '--theme-option-selected'],
      ['--toast-success-text', '--toast-success-background'],
      ['--toast-error-text', '--toast-error-background'],
      ['--toast-warning-text', '--toast-warning-background'],
      ['--toast-info-text', '--toast-info-background'],
    ] as const

    for (const [foreground, background] of pairs) {
      const values = [
        luminance(themeValue(name, foreground)),
        luminance(themeValue(name, background)),
      ].sort((a, b) => b - a)

      assert.ok(
        (values[0] + 0.05) / (values[1] + 0.05) >= 4.5,
        name + ' ' + foreground,
      )
    }
  }

  for (const token of ['--quota-full', '--quota-empty'] as const) {
    assert.ok(1.05 / (luminance(themeValue('light', token)) + 0.05) >= 4.5)
  }
})

interface PlatformAdapter {
  readSystemTheme: () => unknown
  observeSystemTheme: (update: (value: unknown) => void) => () => void
  applyPlatformTheme: (name: ThemeName, mode: ThemeMode) => void
}

/** 使用实际条件编译分支运行平台适配代码，避免测试执行互斥平台 API。
 * @param platform 需要验证的 H5、小程序或 App 分支。
 * @param globals 模拟浏览器或原生宿主提供的 API。
 */
function platformAdapter(
  platform: string,
  globals: Record<string, unknown>,
): PlatformAdapter {
  const path = new URL('../src/services/themePlatform.ts', import.meta.url)
  const require = createRequire(path)
  const {
    initPreContext,
    preJs,
  } = require('@dcloudio/uni-cli-shared/dist/preprocess')

  initPreContext(platform)
  const javascript = ts.transpileModule(preJs(readFileSync(path, 'utf8')), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  const module = { exports: {} as PlatformAdapter }

  new Script(javascript).runInNewContext({
    ...globals,
    module,
    exports: module.exports,
    require,
  })

  return module.exports
}

test('H5 现代和旧 WebView 监听可精确解绑，宿主根节点及浏览器栏颜色同步', () => {
  for (const modern of [true, false]) {
    let listener: ((event: { matches: boolean }) => void) | undefined
    let detached = false
    let metaColor = ''
    const root = { dataset: { theme: '' } }
    const attach = (_type: unknown, value?: unknown) => {
      listener = (modern ? value : _type) as typeof listener
    }
    const detach = (_type: unknown, value?: unknown) => {
      detached = (modern ? value : _type) === listener
    }
    const browserDocument = {
      cookie: '',
      documentElement: root,
      querySelector: () => ({
        setAttribute: (_key: string, value: string) => {
          metaColor = value
        },
      }),
    }
    const adapter = platformAdapter('h5', {
      window: {
        matchMedia: () => ({
          matches: true,
          ...(modern
            ? { addEventListener: attach, removeEventListener: detach }
            : { addListener: attach, removeListener: detach }),
        }),
      },
      document: browserDocument,
    })
    const updates: unknown[] = []
    const stop = adapter.observeSystemTheme((value) => updates.push(value))

    listener?.({ matches: false })

    assert.deepEqual(updates, ['light'])

    assert.equal(adapter.readSystemTheme(), 'dark')

    adapter.applyPlatformTheme('light', 'light')

    assert.equal(root.dataset.theme, 'light')

    assert.equal(metaColor, palette.light['--surface-canvas'])

    assert.match(
      browserDocument.cookie,
      new RegExp('^coder-theme=light; Path=\\/'),
    )

    adapter.applyPlatformTheme('dark', 'system')

    assert.match(browserDocument.cookie, new RegExp('^coder-theme=system;'))

    stop()

    assert.equal(detached, true)
  }
})

test('H5 Cookie 被禁用时仍正确应用工作台主题，不影响原有偏好存储', () => {
  const root = { dataset: { theme: '' } }
  const adapter = platformAdapter('h5', {
    document: {
      documentElement: root,
      querySelector: () => null,
      set cookie(_value: string) {
        throw new Error('Cookies unavailable')
      },
    },
  })

  assert.doesNotThrow(() => adapter.applyPlatformTheme('light', 'light'))

  assert.equal(root.dataset.theme, 'light')
})

test('小程序与 App 使用各自宿主 API，系统监听解绑使用同一回调', () => {
  let registered: unknown
  let unregistered: unknown
  const navigation: unknown[] = []
  const background: unknown[] = []
  const styles: unknown[] = []
  const nativeModes: unknown[] = []
  const globals = {
    uni: {
      getSystemInfoSync: () => ({ theme: 'light' }),
      onThemeChange: (callback: unknown) => {
        registered = callback
      },
      offThemeChange: (callback: unknown) => {
        unregistered = callback
      },
      setNavigationBarColor: (value: unknown) => navigation.push(value),
      setBackgroundColor: (value: unknown) => background.push(value),
    },
    plus: {
      navigator: {
        setStatusBarStyle: (value: unknown) => styles.push(value),
        setStatusBarBackground: (value: unknown) => styles.push(value),
      },
      webview: {
        currentWebview: () => ({
          setStyle: (value: unknown) => styles.push(value),
        }),
      },
      nativeUI: { setUIStyle: (value: unknown) => nativeModes.push(value) },
    },
  }
  const mp = platformAdapter('mp-weixin', globals)

  assert.equal(mp.readSystemTheme(), 'light')
  const stop = mp.observeSystemTheme(() => undefined)

  stop()

  assert.equal(registered, unregistered)

  mp.applyPlatformTheme('light', 'light')

  assert.equal(navigation.length, 1)

  assert.equal(background.length, 1)

  assert.equal(styles.length, 0)

  platformAdapter('app', globals).applyPlatformTheme('dark', 'system')

  assert.equal(navigation.length, 1)

  assert.equal(styles.length, 3)

  assert.deepEqual(nativeModes, ['auto'])
})

test('真实主题生命周期在前台恢复补齐系统变化，卸载后释放平台监听及 Vue 观察', async () => {
  setActivePinia(createPinia())
  const theme = useTheme()

  theme.setMode('system')
  let system = 'dark'
  let resume = () => undefined as void
  let observe: (value: unknown) => void = () => undefined
  let detached = 0
  const applied: string[] = []
  const path = new URL(
    '../src/composables/useThemeLifecycle.ts',
    import.meta.url,
  )
  const require = createRequire(path)
  const javascript = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  const module = { exports: {} as { useThemeLifecycle: () => unknown } }

  new Script(javascript).runInNewContext({
    module,
    exports: module.exports,
    require: (id: string) => {
      if (id === '@dcloudio/uni-app') {
        return {
          onShow: (callback: () => void) => {
            resume = callback
          },
        }
      }

      if (id === '../services/themePlatform') {
        return {
          readSystemTheme: () => system,
          applyPlatformTheme: (name: string) => applied.push(name),
          observeSystemTheme: (callback: typeof observe) => {
            observe = callback

            return () => {
              detached++
            }
          },
        }
      }

      return require(id)
    },
  })
  const app = renderer().createApp({
    setup: () => {
      module.exports.useThemeLifecycle()

      return () => h('view')
    },
  })

  app.mount(node('root'))

  observe('light')

  await nextTick()

  assert.equal(applied.at(-1), 'light')

  system = 'dark'

  resume()

  await nextTick()

  assert.equal(applied.at(-1), 'dark')

  theme.setMode('light')

  await nextTick()

  assert.equal(applied.at(-1), 'light')

  app.unmount()
  const count = applied.length

  theme.setMode('dark')

  await nextTick()

  assert.equal(detached, 1)

  assert.equal(applied.length, count)
})
