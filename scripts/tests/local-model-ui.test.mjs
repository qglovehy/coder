import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { parse, compileScript, compileStyle } from '@vue/compiler-sfc'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const root = fileURLToPath(new URL('../../', import.meta.url))
const mobile = resolve(root, 'apps/mobile')

/** 在浏览器中编译真实弹窗，仅替换连接状态与提示服务。 */
async function fixture() {
  const require = createRequire(resolve(mobile, 'package.json'))
  const {
    initPreContext,
    preJs,
    preHtml,
  } = require('@dcloudio/uni-cli-shared/dist/preprocess')

  initPreContext('h5')
  const styles = []

  for (const name of [
    'theme.css',
    'theme-shape.css',
    'root.css',
    'codex.scss',
  ]) {
    const path = resolve(mobile, 'src/styles', name)
    const result = compileStyle({
      source: await readFile(path, 'utf8'),
      filename: path,
      id: 'base',
      preprocessLang: name.endsWith('.scss') ? 'scss' : undefined,
      preprocessOptions: { silenceDeprecations: ['legacy-js-api'] },
    })

    assert.deepEqual(result.errors, [])

    styles.push(result.code)
  }
  const result = await build({
    stdin: {
      resolveDir: root,
      contents: `
      import {createApp,h,ref} from 'vue'
      import {createPinia} from 'pinia'
      import LocalModelsDialog from './apps/mobile/src/pages/workspace/components/settings/LocalModelsDialog.vue'
      import ApiConnectionsDialog from './apps/mobile/src/pages/workspace/components/settings/ApiConnectionsDialog.vue'
      import ModelControls from './apps/mobile/src/components/ModelControls.vue'
      import TaskModelPicker from './apps/mobile/src/components/TaskModelPicker.vue'
      import {useModelSettings} from './apps/mobile/src/composables/useModelSettings'
      import {usePreferencesStore} from './apps/mobile/src/store/preferences'
      window.uni={getWindowInfo:()=>({windowWidth:innerWidth,windowHeight:innerHeight}),onWindowResize:()=>{},offWindowResize:()=>{},onKeyboardHeightChange:()=>{},offKeyboardHeightChange:()=>{}}
      const mode=ref('local');window.showApi=()=>{mode.value='api'}
      const state={visible:ref(true),localVisible:ref(true),saving:ref(false),loading:ref(false),error:ref(''),connections:ref([]),clearError:()=>{},close:()=>{},closeLocal:()=>{state.localVisible.value=false},readLocalModels:async(value)=>{window.probed=value;return {models:['qwen:8b','qwen:9b','qwen:10b','qwen:11b','qwen:12b','qwen:14b']}},save:async(value)=>{window.saved=value;return {id:'api-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'}},remove:async()=>{}}
      const provider = 'api-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      const models = [
        {id:'qwen4:35b-a3b',name:'qwen4:35b-a3b',isDefault:true,efforts:['off','low','high','xhigh'],defaultEffort:'high'},
        {id:'qwen3.5:4b',name:'qwen3.5:4b',efforts:['off','on'],defaultEffort:'on'},
        {id:'qwen3-coder:30b',name:'qwen3-coder:30b',efforts:[],defaultEffort:''},
      ]
      const Picker = {setup(){
        const preferences = usePreferencesStore()
        preferences.cliProvider = provider
        const settings = useModelSettings(() => 'local-thread')
        settings.setModels(models)
        return () => h(ModelControls,{
          provider,models,model:settings.model.value,effort:settings.effort.value,fast:false,disabled:false,
          promptChoices:[{id:'agent',name:'日常'}],
          onModel:settings.selectModel,onEffort:(value)=>{settings.effort.value=value},
        })
      }}
      const TaskPicker = {setup(){
        const level = ref('medium')
        const model = {id:provider,label:'MiniMaxM4 · MiniMax-M4',efforts:['low','medium','high','xhigh','max'],defaultEffort:'medium'}
        return () => h(TaskModelPicker,{
          label:'分析模型',models:[model],model:provider,effort:level.value,agent:'',
          onEffort:(value)=>{level.value=value},
        })
      }}
      window.showTaskPicker=()=>{mode.value='task'}
      window.showPicker=()=>{mode.value='picker'}
      window.hidePicker=()=>{mode.value='api'}
      createApp({render:()=>mode.value==='task'?h(TaskPicker):mode.value==='picker'?h(Picker):h(mode.value==='local'?LocalModelsDialog:ApiConnectionsDialog,{state,activeProvider:'codex',stacked:innerWidth<620,onUse:()=>{window.used=true}})}).use(createPinia()).mount('#app')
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
        name: 'local-model-dialog',
        /** 处理真实 Vue、SCSS 和 uni-app 的 H5 分支。
         * @param builder 当前 esbuild 编译器。
         */
        setup(builder) {
          builder.onLoad(
            {
              filter: new RegExp(
                '[\\\\/]services[\\\\/](?:message|dialog)\\.ts$',
              ),
            },
            ({ path }) => ({
              contents: path.endsWith('message.ts')
                ? 'export const message={success:()=>{}}'
                : 'export const showDialog=async()=>({confirm:true})',
              loader: 'ts',
            }),
          )

          builder.onLoad(
            { filter: new RegExp('\\.vue$') },
            async ({ path }) => {
              let source = await readFile(path, 'utf8')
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
              const { descriptor } = parse(source)
              const id =
                'data-v-' +
                path.replace(new RegExp('[^a-z]', 'gi'), '').slice(-35)

              for (const style of descriptor.styles) {
                const css = compileStyle({
                  source: style.content,
                  filename: path,
                  id,
                  scoped: style.scoped,
                  preprocessLang: style.lang,
                  preprocessOptions: { silenceDeprecations: ['legacy-js-api'] },
                })

                assert.deepEqual(css.errors, [])

                styles.push(css.code)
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
  '真实本地模型弹窗在桌面和手机可读取、选择并保存模型，无横向溢出',
  { timeout: 60000 },
  async (t) => {
    const content = await fixture()
    const browser = await chromium.launch({
      headless: true,
      ...(process.platform === 'win32' ? { channel: 'msedge' } : {}),
    })

    t.after(() => browser.close())
    const artifacts = resolve(root, '.cache/local-model-ui')

    await mkdir(artifacts, { recursive: true })

    for (const [width, height] of [
      [1280, 800],
      [390, 800],
      [320, 560],
    ]) {
      const page = await browser.newPage({ viewport: { width, height } })
      const errors = []

      page.on('pageerror', (error) => errors.push(error.message))

      await page.route('http://local-model.test/**', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html class="theme-dark"><meta charset="utf-8"><style>${content.css}\nbody{margin:0}view{display:block}text{display:inline}</style><div id="app"></div></html>`,
        }),
      )

      await page.goto('http://local-model.test/')

      await page.addScriptTag({ content: content.script })

      await page.getByRole('dialog', { name: '本地模型管理' }).waitFor()
      const localStyle = await page
        .getByLabel('接入名称', { exact: true })
        .evaluate((input) => {
          const style = getComputedStyle(input.parentElement)

          return {
            radius: style.borderRadius,
            height: style.minHeight,
            border: style.border,
            background: style.backgroundColor,
            padding: style.padding,
          }
        })

      assert.notEqual(localStyle.radius, '0px')

      const cli = page.getByRole('button', { name: 'CLI 工具' })
      const cliList = page.getByRole('listbox', { name: 'CLI 工具' })
      const protocols = page.getByRole('group', { name: '接口协议' })

      assert.equal((await cli.textContent()).trim(), 'Codex CLI')

      assert.equal(
        await protocols
          .getByRole('button', { name: 'Chat Completions' })
          .getAttribute('aria-pressed'),
        'true',
      )

      await cli.click()

      await cliList.getByRole('option', { name: 'Gemini CLI' }).click()

      assert.deepEqual(await protocols.getByRole('button').allTextContents(), [
        'Gemini generateContent',
      ])

      assert.equal(
        await page.getByLabel('服务地址', { exact: true }).inputValue(),
        '',
      )

      await cli.click()

      await cliList.getByRole('option', { name: 'Grok' }).click()

      assert.deepEqual(await protocols.getByRole('button').allTextContents(), [
        'Chat Completions',
        'Responses',
        'Anthropic Messages',
      ])

      await protocols
        .getByRole('button', { name: 'Anthropic Messages' })
        .click()

      await cli.click()

      await cliList.getByRole('option', { name: 'Codex CLI' }).click()

      assert.equal(await protocols.getByRole('button').count(), 2)
      const savedType = width === 390 ? 'claude' : 'codex'
      const savedProtocol = width === 390 ? 'messages' : 'responses'

      if (savedType === 'claude') {
        await cli.click()

        await cliList.getByRole('option', { name: 'Claude CLI' }).click()

        assert.deepEqual(
          await protocols.getByRole('button').allTextContents(),
          ['Anthropic Messages'],
        )
      } else {
        await protocols.getByRole('button', { name: 'Responses' }).click()
      }

      await page.getByLabel('接入名称', { exact: true }).fill('本机 Qwen')

      await page
        .getByRole('button', { name: '读取可用模型', exact: true })
        .click()

      const modelTrigger = page.getByRole('button', { name: '选择可用模型' })
      const modelList = page.getByRole('listbox', { name: '选择可用模型' })

      await modelTrigger.click()

      await page.waitForFunction(() => {
        const menu = document.querySelector('[role="listbox"].shown')

        return menu && getComputedStyle(menu).opacity === '1'
      })

      const triggerBounds = await modelTrigger.boundingBox()
      const menuBounds = await modelList.boundingBox()

      assert.equal(
        await modelList.evaluate((menu) => {
          const { left, width, bottom } = menu.getBoundingClientRect()

          return menu.contains(
            document.elementFromPoint(left + width / 2, bottom - 4),
          )
        }),
        true,
        '下拉菜单底部可点击，不被表单滚动区域裁掉',
      )

      assert.ok(Math.abs(menuBounds.x - triggerBounds.x) <= 1)

      assert.ok(menuBounds.y >= 0 && menuBounds.y + menuBounds.height <= height)

      await page.screenshot({
        path: resolve(artifacts, width + '.png'),
        fullPage: true,
      })

      await modelList.getByRole('option', { name: 'qwen:8b' }).press('Escape')

      assert.equal(await modelTrigger.getAttribute('aria-expanded'), 'false')

      await modelTrigger.click()

      await modelList.getByRole('option', { name: 'qwen:14b' }).click({
        timeout: 3000,
      })

      assert.equal((await modelTrigger.textContent()).trim(), 'qwen:14b')

      const bounds = await page.getByRole('dialog').boundingBox()

      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1)

      assert.deepEqual(errors, [])

      await page
        .getByRole('button', { name: '保存并使用', exact: true })
        .click()

      assert.equal(await page.evaluate(() => window.saved.model), 'qwen:14b')

      assert.equal(await page.evaluate(() => window.saved.apiKey), '')

      assert.equal(
        await page.evaluate(() => window.probed.localProtocol),
        savedProtocol,
      )

      assert.equal(await page.evaluate(() => window.saved.type), savedType)

      assert.equal(
        await page.evaluate(() => window.saved.localProtocol),
        savedProtocol,
      )

      assert.equal(await page.evaluate(() => window.used), true)

      await page.evaluate(() => window.showApi())

      await page.getByRole('dialog', { name: 'API接入管理' }).waitFor()

      assert.equal(
        await page
          .getByLabel('服务地址', { exact: true })
          .getAttribute('placeholder'),
        '请填写 API 服务地址，例如 https://api.example.com/v1',
      )

      const usageField = page.getByLabel('额度查询接口', { exact: true })

      assert.equal(await usageField.inputValue(), '')

      await page
        .getByLabel('服务地址', { exact: true })
        .fill('https://api.example.com/v1')

      assert.equal(
        await usageField.inputValue(),
        'https://api.example.com/v1/usage',
      )

      const apiStyle = await page
        .getByLabel('接入名称', { exact: true })
        .evaluate((input) => {
          const style = getComputedStyle(input.parentElement)

          return {
            radius: style.borderRadius,
            height: style.minHeight,
            border: style.border,
            background: style.backgroundColor,
            padding: style.padding,
          }
        })

      assert.deepEqual(
        localStyle,
        apiStyle,
        '本地模型与 API Key 管理输入框使用完全相同的圆角、边框、尺寸和间距',
      )

      await page.evaluate(() => window.showPicker())

      const trigger = page.locator('.model-settings-trigger')

      await trigger.waitFor({ timeout: 5000 }).catch((error) => {
        assert.deepEqual(errors, [])
        throw error
      })

      assert.match(
        await trigger.getAttribute('aria-label'),
        new RegExp('qwen4:35b-a3b · 高'),
      )

      await trigger.click()
      const picker = page.getByRole('dialog', { name: '模型与智能体' })
      const effort = picker.getByRole('slider', { name: '思考强度' }).first()

      await effort.press('ArrowLeft')

      assert.equal(await effort.getAttribute('aria-valuetext'), '低')

      await page.evaluate(() => window.hidePicker())

      await page.evaluate(() => window.showPicker())

      await page
        .getByRole('button', {
          name: new RegExp('模型设置 · qwen4:35b-a3b · 低'),
        })
        .click()

      await picker
        .getByRole('button', { name: 'qwen3.5:4b', exact: true })
        .click()

      await effort.press('Home')

      assert.equal(await effort.getAttribute('aria-valuetext'), '关闭')

      assert.equal(await effort.getAttribute('aria-valuemax'), '1')

      await picker
        .getByRole('button', { name: 'qwen3-coder:30b', exact: true })
        .click()

      await effort.waitFor({ state: 'hidden' })

      await page.evaluate(() => window.showTaskPicker())

      await trigger.click()
      const task = page.getByRole('dialog', { name: '分析模型' })
      const strength = task.getByRole('slider', { name: '思考强度' }).first()

      assert.equal(await strength.getAttribute('aria-valuemax'), '4')

      assert.equal(await strength.getAttribute('aria-valuetext'), '中')

      for (const label of ['低', '中', '高', '极高', '最高']) {
        await strength.press(label === '低' ? 'Home' : 'ArrowRight')

        assert.equal(await strength.getAttribute('aria-valuetext'), label)

        assert.equal(await task.locator('.current-effort').innerText(), label)
      }

      await page.waitForTimeout(250)

      await page.screenshot({
        path: resolve(artifacts, 'm4-' + width + '.png'),
      })

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)
