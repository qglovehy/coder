import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { compileScript, compileStyle, parse } from '@vue/compiler-sfc'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const root = fileURLToPath(new URL('../../', import.meta.url))
const mobile = resolve(root, 'apps/mobile')
const outerSelector = '.project-scroll > .uni-scroll-view > .uni-scroll-view'

/** 编译真实聊天滚动组件及 uni H5 运行时，使用合成会话构造嵌套侧栏。 */
async function scrollFixture() {
  const styles = [
    await readFile(
      resolve(
        mobile,
        'node_modules/@dcloudio/uni-components/style/scroll-view.css',
      ),
      'utf8',
    ),
  ]
  const result = await build({
    stdin: {
      resolveDir: mobile,
      contents: `
        import { createApp, h } from 'vue'
        import { ScrollView } from '@dcloudio/uni-h5'
        import AppScrollView from './src/components/AppScrollView.vue'
        import ProjectSidebar from './src/pages/workspace/components/sidebar/ProjectSidebar.vue'
        const threads = Array.from({length: 40}, (_, i) => ({ id: String(i), name: 'Chat ' + i, projectId: 'general-chat', turns: [] }))
        const groups = [{ id: 'general-chat', name: 'Chats', threads, collapsed: false }]
        const app = createApp({ render: () => h(ProjectSidebar, {
          groups, connected: true, status: 'connected', currentThreadId: '', currentProjectId: '',
          error: '', busy: false, refreshing: false, manuallyRefreshing: false, reordering: false,
        }) })
        app.component('scroll-view', ScrollView)
        app.mount('#app')
      `,
    },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    alias: {
      vue: resolve(
        mobile,
        'node_modules/@dcloudio/uni-h5-vue/dist/vue.runtime.esm.js',
      ),
      '@': resolve(mobile, 'src'),
    },
    define: {
      'process.env.NODE_ENV': '"development"',
      __VUE_OPTIONS_API__: 'true',
      __VUE_PROD_DEVTOOLS__: 'false',
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
      __UNI_FEATURE_WXS__: 'false',
    },
    plugins: [
      {
        name: 'sidebar-scroll-fixture',
        /** 注册测试页面的 Vue 单文件组件编译。
         * @param builder esbuild 插件注册接口。
         */
        setup(builder) {
          builder.onLoad(
            { filter: new RegExp('\\.vue$') },
            async ({ path }) => {
              const componentSource = await readFile(path, 'utf8')
              const parsed = parse(componentSource).descriptor
              const descriptor =
                parsed.script || parsed.scriptSetup
                  ? parsed
                  : parse(
                      componentSource +
                        '<script setup>/* template only */</script>',
                    ).descriptor
              const id =
                'data-v-' + Buffer.from(path).toString('hex').slice(-36)

              for (const style of descriptor.styles) {
                const compiled = compileStyle({
                  source: style.content,
                  filename: path,
                  id,
                  scoped: style.scoped,
                  preprocessLang: style.lang,
                  preprocessOptions: { silenceDeprecations: ['legacy-js-api'] },
                })

                assert.deepEqual(compiled.errors, [])

                styles.push(compiled.code)
              }
              const script = compileScript(descriptor, {
                id,
                genDefaultAs: 'component',
                inlineTemplate: true,
              })

              return {
                contents:
                  script.content +
                  `\ncomponent.__scopeId = '${id}'; export default component;`,
                loader: 'ts',
                resolveDir: dirname(path),
              }
            },
          )
        },
      },
    ],
  })

  return {
    script: result.outputFiles[0].text,
    css: styles.join('\n'),
  }
}

test(
  'Current sidebar expands chat rows inside the single project scroll view',
  { timeout: 60000 },
  async (context) => {
    const fixture = await scrollFixture()
    const browser = await chromium.launch({
      headless: true,
      ...(process.env.CODER_TEST_BROWSER
        ? { executablePath: process.env.CODER_TEST_BROWSER }
        : process.platform === 'win32'
          ? { channel: 'msedge' }
          : {}),
    })

    context.after(() => browser.close())
    const page = await browser.newPage({
      viewport: { width: 1000, height: 800 },
    })
    const errors = []

    page.on('pageerror', (error) => errors.push(error.message))

    await page.route('http://sidebar.test/', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><meta charset="utf-8"><style>' +
          fixture.css +
          '#app{height:420px}.project-scroll{width:300px;height:200px!important;flex:none!important}.thread-row{height:35px}</style><div id="app"></div>',
      }),
    )

    await page.goto('http://sidebar.test/')

    await page.addScriptTag({
      content: 'globalThis.__uniConfig={globalStyle:{}}; globalThis.uni={};',
    })

    await page.addScriptTag({ content: fixture.script })
    const rows = page.locator('.chat-thread-list .thread-row')

    await rows.first().waitFor()

    assert.equal(await rows.count(), 5)

    await page.locator('.thread-list-toggle').click()

    assert.equal(await rows.count(), 40)
    const outer = page.locator(outerSelector)

    await outer.evaluate((element) => {
      element.scrollTop = 250
    })

    await page.waitForFunction(
      (selector) => document.querySelector(selector).scrollTop > 0,
      outerSelector,
    )

    assert.equal(
      await page.locator('.chat-thread-list .uni-scroll-view').count(),
      0,
    )

    assert.deepEqual(errors, [])
  },
)
