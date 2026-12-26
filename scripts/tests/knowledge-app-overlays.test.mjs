import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { parse, compileScript, compileStyle } from '@vue/compiler-sfc'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '../..')
const mobile = resolve(root, 'apps/mobile')
const require = createRequire(resolve(mobile, 'package.json'))
const {
  initPreContext,
  preJs,
  preHtml,
} = require('@dcloudio/uni-cli-shared/dist/preprocess')

test(
  'App 画像模型和分类菜单在长页面内仍完整可见，菜单显示实际 SVG 图标',
  { timeout: 60000 },
  async () => {
    initPreContext('app')
    const styles = []
    const result = await build({
      stdin: {
        resolveDir: root,
        loader: 'ts',
        contents: `
      import {createApp,h,ref} from 'vue'
      import ModelControls from './apps/mobile/src/components/ModelControls.vue'
      import AppSelect from './apps/mobile/src/components/AppSelect.vue'
      import AppIcon from './apps/mobile/src/components/AppIcon.vue'
      createApp({setup(){const category=ref('other');return ()=>h('view',{class:'knowledge-profile-layout'},[
        h('view',{class:'knowledge-page'},[
          h(AppSelect,{modelValue:category.value,label:'选择分类',floating:true,options:[{value:'other',label:'其他'},{value:'work',label:'工作产出'}],'onUpdate:modelValue':value=>category.value=value}),
          h(ModelControls,{selectionOnly:true,selectionEffort:true,label:'分析模型',models:[{id:'local',name:'本地模型',efforts:['low','high']}],model:'local',effort:'high',fast:false,disabled:false,promptChoices:[{id:'daily',name:'日常'}]}),
          h('view',{style:'height:3000px'})
        ]), h('view',{class:'profile-radar'},'画像依据分布'),
        h('view',{class:'icon-fixture'},['plugin','settings','link','file','calendar'].map(name=>h(AppIcon,{name,svg:true,size:18})))
      ])}}).mount('#app')`,
      },
      alias: { '@': resolve(mobile, 'src'), vue: require.resolve('vue') },
      bundle: true,
      write: false,
      format: 'iife',
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [
        {
          name: 'app-components',
          setup(builder) {
            builder.onResolve({ filter: new RegExp('useTheme$') }, () => ({
              path: 'theme',
              namespace: 'fixture',
            }))

            builder.onLoad(
              { filter: new RegExp('.*'), namespace: 'fixture' },
              () => ({
                contents: 'export const useTheme=()=>({value:()=>"#777"})',
              }),
            )

            builder.onLoad(
              { filter: new RegExp('\\.ts$') },
              async ({ path }) => ({
                contents: preJs(await readFile(path, 'utf8'), path),
                loader: 'ts',
              }),
            )

            builder.onLoad(
              { filter: new RegExp('\\.vue$') },
              async ({ path }) => {
                let source = await readFile(path, 'utf8')
                let { descriptor } = parse(source)

                if (descriptor.scriptSetup) {
                  source = source.replace(descriptor.scriptSetup.content, () =>
                    preJs(descriptor.scriptSetup.content, path),
                  )
                }

                if (descriptor.template) {
                  source = source.replace(descriptor.template.content, () =>
                    preHtml(descriptor.template.content, path).replace(
                      new RegExp('<(\\/?)image\\b', 'g'),
                      '<$1img',
                    ),
                  )
                }

                descriptor = parse(source).descriptor

                for (const style of descriptor.styles) {
                  const compiled = compileStyle({
                    source: style.content,
                    filename: path,
                    id: 'fixture',
                    preprocessLang: style.lang,
                  })

                  assert.deepEqual(compiled.errors, [])

                  styles.push(compiled.code)
                }

                return {
                  contents: compileScript(descriptor, {
                    id: 'fixture',
                    inlineTemplate: true,
                  }).content,
                  resolveDir: resolve(path, '..'),
                  loader: 'ts',
                }
              },
            )
          },
        },
      ],
    })
    const knowledgeCss = compileStyle({
      source: await readFile(
        resolve(
          mobile,
          'src/pages/workspace/components/knowledge/knowledge.scss',
        ),
        'utf8',
      ),
      filename: 'knowledge.scss',
      id: 'knowledge',
      preprocessLang: 'scss',
    })

    assert.deepEqual(knowledgeCss.errors, [])
    const browser = await chromium.launch({ channel: 'msedge', headless: true })

    await mkdir(resolve(root, '.cache/knowledge-app-overlays'), {
      recursive: true,
    })

    try {
      for (const width of [390, 840, 1200]) {
        const page = await browser.newPage({ viewport: { width, height: 800 } })
        const errors = []

        page.on('pageerror', (error) => errors.push(error.message))

        await page.route('http://app.test/static/icons/**', async (route) =>
          route.fulfill({
            body: await readFile(
              resolve(
                mobile,
                'src',
                new URL(route.request().url()).pathname.slice(1),
              ),
            ),
            contentType: 'image/svg+xml',
          }),
        )

        await page.route('http://app.test/', (route) =>
          route.fulfill({
            body: `<style>view,text{display:block}body{margin:0;background:#151515;color:#eee;font:14px Arial}button{color:inherit;background:#333;border:0}img{display:block}:root{--attachment-background:#222;--neutral-dd:#ddd;--neutral-aa:#aaa;--radius-12:12px;--overlay-0009:#0009;--viewport-height:800px} .knowledge-page{padding-top:80px}.icon-fixture{position:fixed;bottom:0;display:flex}</style><style>${styles.join('\n')}${knowledgeCss.code}</style><div id="app"></div>`,
          }),
        )

        await page.goto('http://app.test/')

        await page.evaluate(() => {
          window.uni = {
            getWindowInfo: () => ({
              windowWidth: innerWidth,
              windowHeight: innerHeight,
            }),
            onWindowResize() {},
            offWindowResize() {},
            onKeyboardHeightChange() {},
            offKeyboardHeightChange() {},
            createSelectorQuery() {
              let selector

              return {
                in() {
                  return this
                },
                select(value) {
                  selector = value

                  return this
                },
                boundingClientRect() {
                  return this
                },
                exec(callback) {
                  callback([
                    document.querySelector(selector)?.getBoundingClientRect(),
                  ])
                },
              }
            },
          }
        })

        await page.addScriptTag({ content: result.outputFiles[0].text })

        await page
          .getByRole('button', { name: new RegExp('^分析模型') })
          .click()
        const model = page.getByRole('dialog', { name: '分析模型' })

        await model.waitFor({ state: 'visible' })
        const modelBox = await model.boundingBox()

        assert.ok(
          modelBox.x >= 0 &&
            modelBox.y >= 0 &&
            modelBox.x + modelBox.width <= width &&
            modelBox.y + modelBox.height <= 800,
          JSON.stringify(modelBox),
        )

        await page.screenshot({
          path: resolve(
            root,
            `.cache/knowledge-app-overlays/model-${width}.png`,
          ),
        })

        await model.getByRole('button', { name: '关闭模型选择' }).click()

        await model.waitFor({ state: 'hidden' })

        await page
          .getByRole('button', { name: '选择分类', exact: true })
          .click()
        const category = page.getByRole('listbox', { name: '选择分类' })

        await category.waitFor({ state: 'visible' })
        const categoryBox = await category.boundingBox()

        assert.ok(
          categoryBox.x >= 0 && categoryBox.x + categoryBox.width <= width,
          JSON.stringify(categoryBox),
        )

        await page.screenshot({
          path: resolve(
            root,
            `.cache/knowledge-app-overlays/category-${width}.png`,
          ),
        })

        await category.getByRole('option', { name: '工作产出' }).click()

        await category.waitFor({ state: 'hidden' })

        await page.waitForFunction(() =>
          [...document.querySelectorAll('.icon-fixture img')].every(
            (image) => image.complete && image.naturalWidth > 0,
          ),
        )

        assert.deepEqual(errors, [])

        await page.screenshot({
          path: resolve(root, `.cache/knowledge-app-overlays/${width}.png`),
        })

        await page.close()
      }
    } finally {
      await browser.close()
    }
  },
)
