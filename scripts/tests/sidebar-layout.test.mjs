import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { parse, compileScript, compileStyle } from '@vue/compiler-sfc'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const root = fileURLToPath(new URL('../../', import.meta.url))
const mobile = resolve(root, 'apps/mobile')

/** 编译真实侧栏与菜单样式，检查弹层位置、列表占位及文件下载。 */
async function fixture() {
  const require = createRequire(resolve(mobile, 'package.json'))
  const {
    initPreContext,
    preJs,
    preHtml,
  } = require('@dcloudio/uni-cli-shared/dist/preprocess')

  initPreContext('h5')

  const styles = await Promise.all(
    ['theme.css', 'root.css', 'codex.scss'].map(async (name) => {
      const path = resolve(mobile, 'src/styles', name)
      const result = compileStyle({
        source: await readFile(path, 'utf8'),
        filename: path,
        id: 'base',
        preprocessLang: name.endsWith('.scss') ? 'scss' : undefined,
        preprocessOptions: { silenceDeprecations: ['legacy-js-api'] },
      })

      assert.deepEqual(result.errors, [])

      return result.code
    }),
  )
  const { descriptor: workspace } = parse(
    await readFile(resolve(mobile, 'src/pages/workspace/index.vue'), 'utf8'),
  )

  for (const style of workspace.styles) {
    const compiled = compileStyle({
      source: style.content,
      filename: 'workspace.vue',
      id: 'header',
      preprocessLang: style.lang,
      preprocessOptions: { silenceDeprecations: ['legacy-js-api'] },
    })

    assert.deepEqual(compiled.errors, [])

    styles.push(compiled.code)
  }
  const result = await build({
    stdin: {
      resolveDir: root,
      contents: `
        import {createApp,h} from 'vue'
        import Sidebar from './apps/mobile/src/pages/workspace/components/sidebar/ProjectSidebar.vue'
        import {prepareConversationExport} from './apps/mobile/src/services/conversationExport'
        import {saveExportFile} from './apps/mobile/src/services/saveExportFile'
        window.uni={getWindowInfo:()=>({windowWidth:innerWidth,windowHeight:innerHeight}),onWindowResize:()=>{},offWindowResize:()=>{},onKeyboardHeightChange:()=>{},offKeyboardHeightChange:()=>{},base64ToArrayBuffer:(text)=>Uint8Array.from(atob(text),c=>c.charCodeAt(0)).buffer}
        const groups=Array.from({length:3},(_,index)=>({id:'p'+index,name:index?'项目 '+index:'CodeR',path:'/project/'+index,threads:[{id:'t'+index,projectId:'p'+index,name:'导出会话 '+index,updatedAt:0,turns:[]}],collapsed:false,loaded:true,loading:false,nextCursor:null,error:''}))
        createApp({render:()=>h('div',{class:'workspace',style:'height:100dvh'},[
          h('div',{class:'workspace-sidebar',style:'width:256px;--sidebar-width:256px'},[
            h(Sidebar,{groups,currentThreadId:'t0',currentProjectId:'p0',connected:true,busy:false,refreshing:false,manuallyRefreshing:false,reordering:false,status:'connected',error:'',onExportThread:async(thread,attachments)=>{
              const complete={...thread,turns:[{id:'turn',status:'completed',items:[{id:'q',type:'userMessage',text:'导出我的完整提问',attachments:[{id:'img',name:'截图.png',kind:'image',mime:'image/png',size:3}]},{id:'a',type:'agentMessage',text:'这是回复'}]}]}
              const artifact=await prepareConversationExport(thread,attachments,{read:async()=>complete,file:async()=>btoa('abc'),active:()=>true})
              await saveExportFile(artifact.name,artifact.data,artifact.mime)
            }})
          ]),h('main',{class:'test-main'},'工作区')
        ])}).mount('#app')

      `,
    },
    bundle: true,
    write: false,
    format: 'iife',
    alias: {
      '@': resolve(mobile, 'src'),
      vue: resolve(root, 'node_modules/vue/dist/vue.runtime.esm-bundler.js'),
      pinia: resolve(root, 'node_modules/pinia/dist/pinia.mjs'),
    },
    define: {
      'process.env.NODE_ENV': '"test"',
      __VUE_OPTIONS_API__: 'true',
      __VUE_PROD_DEVTOOLS__: 'false',
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
    },
    plugins: [
      {
        name: 'sidebar-menu-fixture',
        /** 编译真实组件，用 img 对接浏览器中的 uni image 展示层。
         * @param builder 当前测试的 esbuild 编译器。
         */
        setup(builder) {
          builder.onLoad(
            { filter: new RegExp('\\.vue$') },
            async ({ path }) => {
              let source = (await readFile(path, 'utf8')).replace(
                new RegExp('<(\\/?)image\\b', 'g'),
                '<$1img',
              )
              const raw = parse(source).descriptor

              if (raw.scriptSetup) {
                source = source.replace(raw.scriptSetup.content, () =>
                  preJs(raw.scriptSetup.content, path),
                )
              }

              if (raw.template) {
                source = source.replace(raw.template.content, () =>
                  preHtml(raw.template.content, path),
                )
              }

              const componentSource = source
              const parsed = parse(componentSource).descriptor
              const descriptor =
                parsed.script || parsed.scriptSetup
                  ? parsed
                  : parse(
                      componentSource +
                        '<script setup>/* template only */</script>',
                    ).descriptor
              const id =
                'data-v-' +
                path.replace(new RegExp('[^a-z]', 'gi'), '').slice(-35)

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
              const compiled = compileScript(descriptor, {
                id,
                inlineTemplate: true,
                genDefaultAs: 'component',
              })

              return {
                contents:
                  compiled.content +
                  `\ncomponent.__scopeId='${id}';export default component;`,
                loader: 'ts',
                resolveDir: dirname(path),
              }
            },
          )
        },
      },
    ],
  })

  return { script: result.outputFiles[0].text, css: styles.join('\n') }
}

test(
  '侧栏菜单浮在行右侧，不撑高列表，窄屏不裁切，MD 与附件导出均可下载',
  { timeout: 60000 },
  async (context) => {
    const pageFixture = await fixture()
    const browser = await chromium.launch({
      headless: true,
      ...(process.platform === 'win32' ? { channel: 'msedge' } : {}),
    })

    context.after(() => browser.close())

    for (const width of [1280, 390, 320]) {
      for (const theme of ['dark', 'light']) {
        const page = await browser.newPage({
          viewport: { width, height: 500 },
          acceptDownloads: true,
        })
        const errors = []

        page.on('pageerror', (error) => errors.push(error.message))

        await page.route(
          'http://sidebar.test/static/icons/**',
          async (route) => {
            const name = new URL(route.request().url()).pathname
              .split('/')
              .at(-1)

            assert.match(name, new RegExp('^[a-z-]+\\.svg$'))

            await route.fulfill({
              contentType: 'image/svg+xml',
              body: await readFile(resolve(mobile, 'src/static/icons', name)),
            })
          },
        )

        await page.route('http://sidebar.test/', (route) =>
          route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><html class="theme-${theme}"><meta charset="utf-8"><style>${pageFixture.css}
body{margin:0}view{display:block}text{display:inline}scroll-view{display:block;overflow:auto}.test-main{flex:1}.workspace-sidebar{height:100dvh}.sidebar{box-sizing:border-box;height:100%}
</style><div id="app"></div></html>`,
          }),
        )

        await page.goto('http://sidebar.test/')

        await page.addScriptTag({ content: pageFixture.script })

        const rowsBefore = await page
          .locator('.project-group')
          .evaluateAll((rows) =>
            rows.map((row) => row.getBoundingClientRect().height),
          )
        const more = page.getByRole('button', { name: '管理项目：CodeR' })
        const anchor = await more.boundingBox()

        await more.click()

        const menu = page.getByRole('menu', { name: '项目操作' })

        await menu.waitFor({ state: 'visible' })

        await page.waitForTimeout(200)

        const bounds = await menu.boundingBox()

        assert.equal(
          await menu.evaluate((element) => getComputedStyle(element).position),
          'fixed',
        )

        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width)

        assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 500)

        if (width === 1280) {
          assert.ok(bounds.x >= anchor.x + anchor.width + 7)
        }

        assert.deepEqual(
          await page
            .locator('.project-group')
            .evaluateAll((rows) =>
              rows.map((row) => row.getBoundingClientRect().height),
            ),
          rowsBefore,
        )

        assert.equal(await menu.getByRole('menuitem').count(), 5)

        assert.equal(
          await page.evaluate(
            ({ x, y }) =>
              document
                .elementFromPoint(x, y)
                ?.closest('[role="menu"]')
                ?.getAttribute('aria-label'),
            { x: bounds.x + 20, y: bounds.y + 20 },
          ),
          '项目操作',
        )

        await page.keyboard.press('Escape')

        await menu.waitFor({ state: 'hidden' })

        await page.getByRole('button', { name: '管理会话：导出会话 0' }).click()

        const threadMenu = page.getByRole('menu', { name: '会话操作' })

        await threadMenu.waitFor({ state: 'visible' })

        const exportIcon = threadMenu
          .getByRole('menuitem', { name: '导出会话（MD）', exact: true })
          .locator('img')

        await exportIcon.evaluate(async (element) => element.decode())

        assert.ok(
          await exportIcon.evaluate((element) => element.naturalWidth > 0),
        )

        assert.match(
          await exportIcon.evaluate(
            (element) => getComputedStyle(element).filter,
          ),
          new RegExp('brightness\\(0\\).*invert'),
        )

        if (theme === 'dark') {
          const directory = resolve(root, '.cache/sidebar-menu-tests')

          await mkdir(directory, { recursive: true })

          await page.waitForTimeout(200)

          await page.screenshot({
            path: resolve(directory, `menu-${width}.png`),
          })
        }

        const mdPending = page.waitForEvent('download')

        await threadMenu
          .getByRole('menuitem', { name: '导出会话（MD）', exact: true })
          .click()

        const md = await mdPending

        assert.ok(md.suggestedFilename().endsWith('.md'))

        const mdStream = await md.createReadStream()
        const parts = []

        for await (const part of mdStream) {
          parts.push(part)
        }

        assert.match(
          Buffer.concat(parts).toString('utf8'),
          new RegExp('导出我的完整提问'),
        )

        await threadMenu.waitFor({ state: 'hidden' })

        await page.getByRole('button', { name: '管理会话：导出会话 0' }).click()

        const zipPending = page.waitForEvent('download')

        await threadMenu
          .getByRole('menuitem', { name: '导出含附件（ZIP）', exact: true })
          .click()

        const zip = await zipPending

        assert.ok(zip.suggestedFilename().endsWith('.zip'))

        assert.deepEqual(
          await page
            .locator('.project-group')
            .evaluateAll((rows) =>
              rows.map((row) => row.getBoundingClientRect().height),
            ),
          rowsBefore,
        )

        assert.deepEqual(errors, [])

        await page.close()
      }
    }
  },
)
