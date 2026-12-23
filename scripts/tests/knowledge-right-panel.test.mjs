import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse, compileScript, compileStyle } from '@vue/compiler-sfc'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const root = fileURLToPath(new URL('../../', import.meta.url))
const mobile = resolve(root, 'apps/mobile')

/** Render the actual right panel with enough passages to exercise scrolling.
 * @param history Whether to include per-answer citation history.
 * @param entry Optional Vue entry for testing a standalone knowledge component.
 */
async function fixture(history = false, entry = '') {
  const styles = []

  for (const name of [
    'theme.css',
    'theme-shape.css',
    'root.css',
    'codex.scss',
  ]) {
    const filename = resolve(mobile, 'src/styles', name)
    const compiled = compileStyle({
      source: await readFile(filename, 'utf8'),
      filename,
      id: 'base',
      preprocessLang: name.endsWith('scss') ? 'scss' : undefined,
      preprocessOptions: { silenceDeprecations: ['legacy-js-api'] },
    })

    assert.deepEqual(compiled.errors, [])

    styles.push(compiled.code)
  }
  const result = await build({
    stdin: {
      resolveDir: root,
      contents: entry || `
      import {createApp,h,ref} from 'vue';
      import Panel from './apps/mobile/src/pages/workspace/components/sidebar/WorkspaceRightPanel.vue';
      import References from './apps/mobile/src/components/KnowledgeCitationList.vue';
      const collapsed=ref(false);
      const enabled=ref(true);
      window.toggleKnowledge=()=>enabled.value=!enabled.value;
      const promptsCollapsed=ref(false);
      const promptChoices=ref([{id:'a',name:'AI Agent'}]);
      window.expandManyPrompts=()=>{promptChoices.value=Array.from({length:30},(_,index)=>({id:'agent-'+index,name:'Agent '+index}));promptsCollapsed.value=false;collapsed.value=false};
      const citations=ref(Array.from({length:6},(_,i)=>({id:'rag',kind:'source',title:'RAG是什么',number:i+1,date:'',excerpt:'片段 '+(i+1)+'：检索增强生成先查找相关资料，再结合原文回答问题。'.repeat(4)})));
      window.addOtherSource=()=>citations.value.push({...citations.value[0],id:'another',number:7});
      window.addMemorySource=()=>citations.value.push({id:'memory',kind:'source',origin:'soul',title:'上次的进展',number:8,date:'2026-12-11',excerpt:'已记录测试结果'});
      window.opened=[];
      window.openedCitations=[];
      const open=c=>{window.opened.push(c.number);window.openedCitations.push(c)};
      const panel=()=>h(Panel,{
        showMemory:true,memoryCollapsed:false,promptsCollapsed:promptsCollapsed.value,snapshot:null,
        promptChoices:promptChoices.value,promptCategory:'',defaultPromptCategory:'a',promptDisabled:false,
        knowledgeStatus:enabled.value?'已引用 6 段资料':undefined,knowledgeCollapsed:collapsed.value,
        citations:citations.value,
        onCollapse:(section,value)=>{if(section==='knowledgeCollapsed'){collapsed.value=value}else if(section==='promptsCollapsed'){promptsCollapsed.value=value}},
        onOpenCitation:open
      });
      const turns=ref([
        {title:'RAG 是什么',citations:citations.value},
        {title:'LangChain 是什么',citations:citations.value.slice(0,2).map(c=>({...c,id:'langchain',title:'LangChain 是什么',excerpt:'LangChain 原文'}))}
      ]);
      window.addTurn=()=>turns.value.push({title:'第三次提问',citations:[]});
      createApp({setup:()=>()=>${history} ? h('div',[
        h('main',{style:'width:min(700px,calc(100vw - 360px));padding:24px 34px'},turns.value.map(turn=>h('section',{class:'reference-turn',style:'margin-bottom:40px'},[
          h('h2',turn.title),h('p','回答正文'),
          enabled.value ? h(References,{citations:turn.citations,compact:true,onOpen:open}) : null,
          h('p',{class:'completed',style:'color:#888;margin-top:14px'},'✓ 已完成')
        ]))),panel()
      ]) : panel()}).mount('#app');
    `,
    },
    bundle: true,
    write: false,
    format: 'iife',
    alias: {
      '@': resolve(mobile, 'src'),
      vue: resolve(mobile, 'node_modules/vue/dist/vue.runtime.esm-bundler.js'),
    },
    define: {
      'process.env.NODE_ENV': '"test"',
      __VUE_OPTIONS_API__: 'true',
      __VUE_PROD_DEVTOOLS__: 'false',
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
    },
    plugins: [
      {
        name: 'vue-panel',
        /** Compile the real Vue template and its scoped styles.
         * @param builder Browser fixture bundler.
         */
        setup(builder) {
          builder.onResolve({ filter: new RegExp('AppIcon\\.vue$') }, () => ({
            path: 'icon',
            namespace: 'stub',
          }))

          builder.onLoad({ filter: new RegExp('.*'), namespace: 'stub' }, () => ({
            contents: `import {h} from 'vue';export default {render(){return h('span','◈')}}`,
            resolveDir: mobile,
          }))

          builder.onLoad({ filter: new RegExp('\\.vue$') }, async ({ path }) => {
            const { descriptor } = parse(await readFile(path, 'utf8'))
            const id = 'data-v-' + path.replace(new RegExp('[^a-z]', 'gi'), '').slice(-30)

            for (const style of descriptor.styles) {
              const compiled = compileStyle({
                source: style.content,
                filename: path,
                id,
                scoped: style.scoped,
                preprocessLang: style.lang,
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
          })
        },
      },
    ],
  })

  return { script: result.outputFiles[0].text, css: styles.join('\n') }
}

test('画像显示实际批次、耗时和重试，汇总与完成分开显示', async (context) => {
  const content = await fixture(false, `
    import {createApp,h,ref} from 'vue'
    import Progress from './apps/mobile/src/pages/workspace/components/knowledge/KnowledgeAnalysisProgress.vue'
    const analysis=ref({
      status:'running',sourceIds:Array(18),reviewed:6,elapsedMs:603000,
      progress:{phase:'reading',batch:4,retry:'output',waitingMs:61000}
    })
    window.updateAnalysis=value=>Object.assign(analysis.value,value)
    createApp({render:()=>h(Progress,{analysis:analysis.value,connected:true})}).mount('#app')
  `)
  const browser = await chromium.launch({
    headless: true,
    ...(process.platform === 'win32' ? { channel: 'msedge' } : {}),
  })

  context.after(() => browser.close())
  const page = await browser.newPage()
  const filename = resolve(mobile, 'src/pages/workspace/components/knowledge/knowledge.scss')
  const style = compileStyle({
    source: await readFile(filename, 'utf8'),
    filename,
    id: 'knowledge',
    preprocessLang: 'scss',
    preprocessOptions: { silenceDeprecations: ['legacy-js-api'] },
  })

  assert.deepEqual(style.errors, [])

  await page.setContent(`<style>${content.css}\n${style.code}</style><div class="knowledge-page" id="app"></div>`)

  await page.addScriptTag({ content: content.script })
  const progress = page.locator('.knowledge-analysis-progress')

  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 500 })
    const text = await progress.textContent()

    assert.match(text, new RegExp('第 4 批资料'))

    assert.match(text, new RegExp('已用 10分钟3秒'))

    assert.match(text, new RegExp('6 \\/ 18 份'))

    assert.match(text, new RegExp('正在重试.*等待模型回复 1分钟1秒'))

    assert.equal(await progress.evaluate((el) => el.scrollWidth <= el.clientWidth), true)

    const track = await page.getByRole('progressbar').boundingBox()
    const fill = await page.locator('.app-progress-fill').boundingBox()

    assert.ok(fill.height > 0 && Math.abs(fill.width / track.width - 0.33) < 0.01)

    if (process.env.CODER_KNOWLEDGE_SCREENSHOT) {
      await page.screenshot({
        path: process.env.CODER_KNOWLEDGE_SCREENSHOT.replace('.png', '-progress-' + width + '.png'),
      })
    }
  }

  await page.evaluate(() => window.updateAnalysis({
    reviewed: 18, progress: {phase:'final',waitingMs:2000},
  }))

  assert.match(await progress.textContent(), new RegExp('正在汇总个人画像'))

  assert.doesNotMatch(await progress.textContent(), new RegExp('分析完成|重试'))

  await page.evaluate(() => window.updateAnalysis({status:'ready',elapsedMs:690000}))

  assert.match(await progress.textContent(), new RegExp('分析完成.*18 份资料.*11分钟30秒'))

  assert.equal(await page.getByRole('progressbar').count(), 0)
})

test('compact reference lists remain with earlier answers and hide with the knowledge switch', async (context) => {
  const fixturePage = await fixture(true)
  const browser = await chromium.launch({ channel: 'msedge', headless: true })

  context.after(() => browser.close())

  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })

  await page.setContent(
    `<style>${fixturePage.css}</style><div id="app" style="position:relative;top:66px"></div>`,
  )

  await page.addScriptTag({ content: fixturePage.script })

  await page.evaluate(() => window.addTurn())

  assert.equal(await page.locator('main .knowledge-citation-list').count(), 2)

  assert.equal(await page.locator('main .knowledge-citation-title').count(), 2)

  for (const section of await page.locator('.reference-turn').all()) {
    const references = section.locator('.knowledge-citation-list')

    if (await references.count()) {
      const box = await references.boundingBox()
      const footer = await section.locator('.completed').boundingBox()

      assert.ok(box.y + box.height <= footer.y)
    }
  }

  await page.locator('main .knowledge-citation').nth(1).click()

  assert.equal(await page.evaluate(() => window.openedCitations[0].id), 'rag')

  assert.equal(await page.evaluate(() => window.openedCitations[0].number), 2)

  await page.evaluate(() => window.toggleKnowledge())

  await page.waitForFunction(
    () => !document.querySelector('.knowledge-citation-list'),
  )

  assert.equal(await page.locator('.right-panel-knowledge').count(), 0)

  await page.evaluate(() => window.toggleKnowledge())

  await page.waitForFunction(
    () =>
      document.querySelectorAll('main .knowledge-citation-list').length === 2,
  )

  if (process.env.CODER_KNOWLEDGE_SCREENSHOT) {
    await page.screenshot({
      path: process.env.CODER_KNOWLEDGE_SCREENSHOT.replace(
        new RegExp('\\.png$'),
        '-footer.png',
      ),
    })
  }
})

test('citation panel stays inside short viewports, scrolls at its edge and preserves click and collapse', async (context) => {
  const fixturePage = await fixture()
  const browser = await chromium.launch({
    headless: true,
    ...(process.platform === 'win32' ? { channel: 'msedge' } : {}),
  })

  context.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1920, height: 900 } })
  const errors = []

  page.on('pageerror', (error) => errors.push(error.message))

  await page.setContent(
    `<html><head><style>${fixturePage.css}\nview{display:block}body{margin:0;background:#101010}.workspace{top:66px;height:calc(100dvh - 66px)}.workspace-right-panel{--right-panel-width:300px;--viewport-height:100dvh}</style></head><body><div id="app" class="workspace"></div></body></html>`,
  )

  await page.addScriptTag({ content: fixturePage.script })

  for (const height of [900, 600, 360, 220]) {
    await page.setViewportSize({ width: 1920, height })
    const bounds = await page.locator('.workspace-right-panel').boundingBox()

    assert.ok(bounds.y + bounds.height <= height)

    const citationHeight = await page
      .locator('.right-panel-knowledge')
      .boundingBox()

    assert.ok(citationHeight.height <= height / 2 + 1)

    if (height >= 360) {
      const citationBounds = await page
        .locator('.right-panel-knowledge')
        .boundingBox()

      assert.ok(
        citationBounds.y + citationBounds.height <=
          bounds.y + bounds.height + 1,
      )
    }

    if (height === 900) {
      const list = page.locator('.right-panel-citations')

      assert.equal(await page.locator('.knowledge-citation-title').count(), 1)

      assert.equal(await page.locator('.knowledge-citation').count(), 6)

      for (const selector of [
        '.knowledge-citation-title',
        '.knowledge-citation-excerpt',
      ]) {
        assert.equal(
          await page
            .locator(selector)
            .first()
            .evaluate((element) => getComputedStyle(element).textAlign),
          'left',
        )
      }

      await page.locator('.knowledge-citation').first().hover()

      assert.equal(
        await page
          .locator('.knowledge-citation')
          .first()
          .evaluate((element) => getComputedStyle(element).backgroundColor),
        'rgba(0, 0, 0, 0)',
      )

      assert.ok(
        await list.evaluate(
          (element) => element.scrollHeight > element.clientHeight,
        ),
      )
      const edge = await list.boundingBox()
      const card = await page.locator('.right-panel-knowledge').boundingBox()

      assert.ok(Math.abs(edge.x + edge.width - (card.x + card.width - 1)) < 2)

      await page.locator('.knowledge-citation').first().click()

      assert.deepEqual(await page.evaluate(() => window.opened), [1])

      if (process.env.CODER_KNOWLEDGE_SCREENSHOT) {
        await page.screenshot({ path: process.env.CODER_KNOWLEDGE_SCREENSHOT })
      }
    }
  }

  await page.setViewportSize({ width: 1280, height: 700 })

  await page.evaluate(() => window.addOtherSource())

  await page.waitForFunction(
    () => document.querySelectorAll('.knowledge-citation-title').length === 2,
  )

  assert.equal(await page.locator('.knowledge-citation').count(), 7)

  await page.evaluate(() => window.addMemorySource())
  const memory = page.getByRole('button', {
    name: '查看引用 [8] 智能体记忆 · 上次的进展',
  })

  assert.match(await memory.innerText(), new RegExp('已记录测试结果'))

  await memory.click()

  assert.equal(
    await page.evaluate(() => window.openedCitations.at(-1).origin),
    'soul',
  )

  await page
    .locator('.right-panel-knowledge .right-panel-section-toggle')
    .click()

  assert.equal(
    await page
      .locator('.right-panel-knowledge .right-panel-section-toggle')
      .getAttribute('aria-expanded'),
    'false',
  )

  assert.deepEqual(errors, [])

  await page.evaluate(() => window.expandManyPrompts())

  for (const height of [900, 600, 360]) {
    await page.setViewportSize({ width: 1280, height })

    const panel = await page.locator('.workspace-right-panel').boundingBox()
    const citations = await page.locator('.right-panel-knowledge').boundingBox()
    const prompts = await page
      .locator('.right-panel-prompts-section')
      .boundingBox()

    assert.ok(panel.y + panel.height <= height)

    assert.ok(citations.height <= height / 2 + 1)

    assert.ok(citations.y + citations.height <= panel.y + panel.height + 1)

    assert.ok(prompts.y + prompts.height <= panel.y + panel.height + 1)

    const promptList = page.locator('.right-panel-prompts')
    const promptListBounds = await promptList.boundingBox()

    assert.equal(
      promptListBounds.x + promptListBounds.width,
      prompts.x + prompts.width - 1,
    )

    assert.ok(
      await promptList.evaluate(
        (element) => element.scrollHeight > element.clientHeight,
      ),
    )

    const headingBefore = await page
      .locator('.right-panel-prompts-section .right-panel-heading')
      .boundingBox()

    await promptList.evaluate((element) => {
      element.scrollTop = element.scrollHeight
    })

    const headingAfter = await page
      .locator('.right-panel-prompts-section .right-panel-heading')
      .boundingBox()

    assert.equal(headingBefore.y, headingAfter.y)

    if (height === 600 && process.env.CODER_KNOWLEDGE_SCREENSHOT) {
      await page.screenshot({
        path: process.env.CODER_KNOWLEDGE_SCREENSHOT.replace(
          new RegExp('\\.png$'),
          '-many.png',
        ),
      })
    }
  }
})
