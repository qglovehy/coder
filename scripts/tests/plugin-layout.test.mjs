import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import {
  parse,
  compileScript,
  compileStyle,
  compileTemplate,
} from '@vue/compiler-sfc'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import sharp from 'sharp'
import { connectionView } from '../../plugins/mcp-connector/views.mjs'
import { defaultRepairPolicy } from '../../plugins/mcp-connector/repair-policy.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const mobile = resolve(root, 'apps/mobile')
const mcpDescription = '读取接口详情\n' + 'long-tool-description-'.repeat(40)

/** 确认悬浮只改变文字颜色，保留按钮原有背景与边框。
 * @param button 要检查的按钮。
 */
async function checkTextHover(button) {
  await button.page().mouse.move(0, 0)

  /** 读取按钮悬浮前后的可见样式。
   * @param element 浏览器中的实际按钮。
   */
  const styles = (element) => {
    const style = getComputedStyle(element)

    return {
      color: style.color,
      background: style.backgroundColor,
      border: style.borderTopWidth === '0px' ? '' : style.borderColor,
      decoration: style.textDecorationLine,
    }
  }
  const before = await button.evaluate(styles)

  await button.hover()

  const after = await button.evaluate(styles)

  assert.notEqual(after.color, before.color)

  assert.equal(after.background, before.background)

  assert.equal(after.border, before.border)

  assert.equal(after.decoration, 'none')
}

/** 验证导航按钮的图标、触控区域及鼠标和键盘反馈。
 * @param page 当前浏览器页面。
 * @param label 按钮文字。
 * @param icon SVG 文件名。
 */
async function checkNavigationButton(page, label, icon) {
  const button = page.getByRole('button', { name: label, exact: true })
  const image = button.locator(`img[src="/static/icons/${icon}.svg"]`)

  await button.scrollIntoViewIfNeeded()

  assert.equal(
    await image.evaluate(async (element) => {
      await element.decode()

      return element.naturalWidth > 0
    }),
    true,
    label + '加载对应的 SVG',
  )

  await page.mouse.move(0, 0)

  const initial = await button.evaluate((element) => {
    const style = getComputedStyle(element)
    const bounds = element.getBoundingClientRect()

    return {
      height: bounds.height,
      inViewport: bounds.x >= 0 && bounds.right <= innerWidth,
      background: style.backgroundColor,
      border: style.borderTopWidth,
      borderStyle: style.borderTopStyle,
    }
  })

  assert.ok(
    initial.height >= 44 && initial.inViewport,
    label + '可触控且不溢出：' + JSON.stringify(initial),
  )

  assert.notEqual(initial.background, 'rgba(0, 0, 0, 0)')

  assert.equal(initial.border, '1px')

  assert.equal(initial.borderStyle, 'solid')

  await page.keyboard.press('Tab')

  await button.focus()

  assert.equal(
    await button.evaluate((element) => getComputedStyle(element).outlineWidth),
    '2px',
    label + '键盘焦点可见',
  )

  await button.hover()

  const hovered = await button.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  )

  assert.notEqual(hovered, initial.background, label + '悬浮反馈')

  await page.mouse.down()

  try {
    assert.notEqual(
      await button.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      ),
      hovered,
      label + '按下反馈',
    )
  } finally {
    await page.mouse.move(0, 0)

    await page.mouse.up()
  }
}

/** 编译真实工具抽屉与共享弹窗，在独立页面检查尺寸和聊天占位。 */
async function fixture() {
  const require = createRequire(resolve(mobile, 'package.json'))
  const {
    initPreContext,
    preJs,
    preHtml,
  } = require('@dcloudio/uni-cli-shared/dist/preprocess')

  initPreContext('h5')

  const postcss = require('postcss')
  const { uniPostcssPlugin } = require('@dcloudio/uni-cli-shared/dist/postcss')

  const styles = await Promise.all(
    ['theme.css', 'theme-shape.css', 'root.css', 'codex.scss'].map(
      async (name) => {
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
      },
    ),
  )

  styles.unshift(
    await readFile(
      resolve(root, 'node_modules/@dcloudio/uni-components/style/input.css'),
      'utf8',
    ),
  )
  const knowledgeStyles = resolve(
    mobile,
    'src/pages/workspace/components/knowledge/knowledge.scss',
  )
  const compiledKnowledge = compileStyle({
    source: await readFile(knowledgeStyles, 'utf8'),
    filename: knowledgeStyles,
    id: 'knowledge',
    preprocessLang: 'scss',
    preprocessOptions: { silenceDeprecations: ['legacy-js-api'] },
  })

  assert.deepEqual(compiledKnowledge.errors, [])

  styles.push(compiledKnowledge.code)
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
        import {computed, createApp, h, nextTick, ref} from 'vue'
        import {createPinia} from 'pinia'
        import {createApplicationPinia} from './apps/mobile/src/store'
        import {usePreferencesStore} from './apps/mobile/src/store/preferences'
        import {useThreadStore} from './apps/mobile/src/store/thread'
        import Outlet from './packages/plugin-ui/src/PluginOutlet.vue'
        import TaskSchedules from './apps/mobile/src/pages/workspace/components/TaskSchedules.vue'
        import OmniFeatures from './apps/mobile/src/pages/workspace/omni/OmniFeatures.vue'
        import Icon from './apps/mobile/src/components/AppIcon.vue'
        import Temperature from './apps/mobile/src/pages/workspace/components/temperature/ComputerTemperature.vue'
        import Battery from './apps/mobile/src/pages/workspace/components/battery/ComputerBattery.vue'
        import Memory from './apps/mobile/src/pages/workspace/components/memory/ComputerMemory.vue'
        import DesktopNetworkStatus from './apps/mobile/src/pages/workspace/components/memory/DesktopNetworkStatus.vue'
        import OmniHeader from './apps/mobile/src/pages/workspace/omni/OmniHeader.vue'
        import OmniProgress from './apps/mobile/src/pages/workspace/omni/OmniProgress.vue'
        import ResourceDetails from './apps/mobile/src/pages/workspace/components/memory/ComputerResourceDetails.vue'
        import UserSettings from './apps/mobile/src/pages/workspace/components/settings/UserSettingsPanel.vue'
        import SkillEditorDialog from './apps/mobile/src/pages/workspace/components/settings/SkillEditorDialog.vue'
        import {useSkillManagement} from './apps/mobile/src/composables/useSkillManagement'
        import FormDialog from './apps/mobile/src/components/AppFormDialog.vue'
        import AppDialog from './apps/mobile/src/components/AppDialog.vue'
        import ModelControls from './apps/mobile/src/components/ModelControls.vue'
        import TaskModelPicker from './apps/mobile/src/components/TaskModelPicker.vue'
        import KnowledgeImport from './apps/mobile/src/pages/workspace/components/knowledge/KnowledgeImport.vue'
        import PersonalKnowledgePage from './apps/mobile/src/pages/workspace/components/knowledge/PersonalKnowledgePage.vue'
        import AppRichTextEditor from './apps/mobile/src/components/AppRichTextEditor.vue'
        import KnowledgeNoteEditor from './apps/mobile/src/pages/workspace/components/knowledge/KnowledgeNoteEditor.vue'
        import WebPageReader from './apps/mobile/src/components/WebPageReader.vue'
        import {openImageTaskKey} from './apps/mobile/src/composables/useRichTextFormat'
        import {taskModelPickerActions} from './apps/mobile/src/services/taskModelPicker'
        import H5MarkdownContent from './apps/mobile/src/components/H5MarkdownContent.vue'
        import MixedAnswerContent from './apps/mobile/src/components/MixedAnswerContent.vue'
        import MessageContent from './apps/mobile/src/pages/workspace/components/chat/MessageContent.vue'
        import ChatStream from './apps/mobile/src/pages/workspace/components/chat/ChatStream.vue'
        import AssistantPage from './apps/mobile/src/pages/workspace/components/assistant/AssistantPage.vue'
        import {conversationAnswer,presentConversationTurn} from './packages/protocol/src/conversationMixedAnswer'
        import RightPanel from './apps/mobile/src/pages/workspace/components/sidebar/WorkspaceRightPanel.vue'
        import {startTurn} from './apps/mobile/src/services/turn'
        import {transport} from './apps/mobile/src/services/transport'
        const resourceVisible = ref(false)
        const resourceSnapshot = {totalBytes:4294967296,availableBytes:1073741824,bandwidth:null,network:{downloadBytesPerSecond:54000,uploadBytesPerSecond:8000,receivedBytes:30000000,sentBytes:10000000},updatedAt:Date.now()}
        const headerResource = ref(resourceSnapshot)
        window.setHeaderResource = (sample) => {
          headerResource.value = sample === null
            ? null
            : {...resourceSnapshot, ...sample}
          return nextTick()
        }
        const readProcesses = async () => ({
          updatedAt:Date.now(),
          sessions:[
            {threadId:'s1',title:'排查登录超时',provider:'codex',memory:{pid:701,rssBytes:402653184,scope:'shared'}},
            {threadId:'s2',title:'检查移动端登录页和历史消息滚动时的视觉与交互表现',provider:'claude',memory:{pid:702,rssBytes:134217728,scope:'tree'}},
          ],
          coderTop:[{pid:701,name:'codex',rssBytes:402653184}],
          hostTop:[{pid:101,name:'mysqld',rssBytes:536870912},...Array.from({length:12},(_,index)=>({pid:102+index,name:'worker-'+index,rssBytes:134217728}))],
        })
        const outlet = ref(null)
        const draft = ref('明天整理本周销售数据')
        const draftAttachments = ref([{key:'composer-picture',name:'输入框截图.png',size:4,mime:'image/png',preview:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',status:'ready',removed:false,source:{read:async()=>'aW1n',dispose:()=>{throw new Error('输入框资源不应被插件释放')}}}])
        window.updateComposerDraft = (value, clearImages = false) => {
          draft.value = value
          if (clearImages) {draftAttachments.value = []}
        }
        window.getCurrentPages = () => []
        window.uni ??= {
          onWindowResize(){}, offWindowResize(){},
          onKeyboardHeightChange(){}, offKeyboardHeightChange(){},
          getWindowInfo: () => ({windowWidth:innerWidth,windowHeight:innerHeight}),
        }
        const state = createPinia()
        const preferences = usePreferencesStore(state)
        preferences.themeMode = document.documentElement.dataset.theme
        window.showSearchOptimizationSettings = (supportsSearchOptimization = true, initialPage = 'settings') => {
          const container = document.createElement('main')
          document.getElementById('app').replaceChildren(container)
          const currentPage = ref(initialPage)
          window.showKnowledgeOverview = () => { currentPage.value = 'overview' }
          const models = [
            {id:'api-11111111111111111111111111111111',label:'本机接入 · 本地文本模型',local:true,efforts:['low','high'],defaultEffort:'high'},
            {id:'api-22222222222222222222222222222222',label:'云端接入 · 云端模型'},
            {id:'cli:codex2:reasoner',label:'推理模型',efforts:['low','high'],defaultEffort:'high'},
          ]
          const settings = {dailyRecordSoul:false,dailyEnabled:false,dailyTime:'21:00',modelId:''}
          preferences.promptCategories.categories.push({id:'prompt-life',name:'日常',instructions:'按事件整理'})
          preferences.promptCategories.activeId = 'prompt-life'
          window.searchOptimizationSettings = settings
          window.searchOptimizationCalls = 0
          window.stopSearchOptimizationCalls = 0
          window.searchOptimizationProgressReads = 0
          window.knowledgeStatusCalls = 0
          window.knowledgeModelSettingsOpened = false
          let backfill
          window.setSearchOptimization = (job) => {
            backfill = {...(backfill?.jobId && {jobId:backfill.jobId}),...job}
          }
          const visible = ref(true)
          transport.request = async (action, payload) => {
            if (action === 'knowledge.embeddingStatus') return {active:true}
            if (action === 'knowledge.models') return models
            if (action === 'editor.models') return []
            if (action === 'knowledge.export') {
              await new Promise(resolve => { window.finishKnowledgeExport = resolve })
              return {name:'个人知识库.zip'}
            }
            if (action === 'knowledge.status') {
              window.knowledgeStatusCalls++
              return {models,settings:{...settings},sources:[],documents:[],desktopExport:true,backupImport:true,...(supportsSearchOptimization && {searchOptimizationSupported:true,searchOptimization:backfill})}
            }
            if (action === 'knowledge.segmentDestination') {
              const model = models.find(({id}) => id === payload.modelId)
              return {label:model.label,local:!!model.local}
            }
            if (supportsSearchOptimization && action === 'knowledge.configureIndexTerms') {
              if (payload.modelId !== undefined) settings.indexTermsModelId = payload.modelId
              if (payload.effort !== undefined) settings.indexTermsEffort = payload.effort
              if (payload.agentId !== undefined) settings.indexTermsAgentId = payload.agentId
              return {...settings}
            }
            if (supportsSearchOptimization && action === 'knowledge.optimizeSearch') {
              window.searchOptimizationCalls++
              window.searchOptimizationRequest = payload
              backfill = {jobId:'optimization-' + window.searchOptimizationCalls,status:'running',processed:0,checked:0}
              return backfill
            }
            if (supportsSearchOptimization && action === 'knowledge.stopSearchOptimization') {
              window.stopSearchOptimizationCalls++
              window.stopSearchOptimizationRequest = payload
              if (backfill?.jobId === payload.jobId && backfill.status === 'running') {
                backfill = {...backfill,status:'cancelled'}
              }
              return backfill
            }
            if (supportsSearchOptimization && action === 'knowledge.restoreSearch') {
              backfill = {status:'running',operation:'restore',processed:0,checked:0}
              return backfill
            }
            if (supportsSearchOptimization && action === 'knowledge.searchOptimizationStatus') {
              window.searchOptimizationProgressReads++
              return backfill
            }
            throw new Error(action)
          }
          window.reopenSearchOptimizationSettings = async () => {
            visible.value = false
            await nextTick()
            visible.value = true
          }
          createApp({render:()=>[
            visible.value ? h(PersonalKnowledgePage,{page:currentPage.value,connected:true,onNavigate:page=>{currentPage.value=page}}) : null,
            h(AppDialog),
          ]}).use(state).provide(taskModelPickerActions,{
            configureModels: () => { window.knowledgeModelSettingsOpened = true },
            manageAgents: () => {},
          }).mount(container)
        }
        window.showOmniHeader = () => {
          const container = document.createElement('main')
          container.className = 'workspace'
          document.getElementById('app').replaceChildren(container)
          const heading = ref({})
          window.setFixtureOmniHeading = props => { heading.value = props }
          createApp({render: () => h('section', { class: 'workspace-main omni-workspace' }, [
            h(OmniHeader, heading.value, {
              network: ({stacked, glass}) => h(DesktopNetworkStatus, {
                stacked, class: {'liquid-glass':glass}, traffic:{download:'21.4 kB/s',upload:'43.8 kB/s'},
                onOpen: () => { window.fixtureNetworkOpened = true },
              }),
              device: () => h('button', {class:'omni-device-link'}, '连接电脑'),
            }),
          ])}).mount(container)
        }
        window.showSourceLibrary = (page = 'sources') => {
          const container = document.createElement('main')
          document.getElementById('app').replaceChildren(container)
          const source = {id:'source-edit',title:'资料标题示例',type:'document',date:'2026-12-19',daily:false,bytes:200,format:'markdown',text:['# 资料标题示例','','## 正文小节','','原始正文'].join(String.fromCharCode(10))}
          window.sourceSaveCalls = []
          window.savedSource = {...source}
          window.createdSource = undefined
          window.failSourceCreate = false
          window.savedOriginals = [{id:'file-a',name:'b.png'},{id:'file-b',name:'另一份很长的附件名称.html'}]
          window.failSourceSave = false
          transport.request = async (action, payload) => {
            if (action === 'knowledge.embeddingStatus') return {active:true}
            if (action === 'knowledge.models') return []
            if (action === 'editor.models') return []
            if (action === 'knowledge.status') return {models:[],sourceCategoryEditing:true,articleAttachments:true,articleAttachmentEditing:true,nativeOpen:true,settings:{dailyEnabled:false,dailyTime:'21:00',modelId:''},sources:[{...window.savedSource},...(window.createdSource ? [{...window.createdSource}] : [])],documents:[]}
            if (action === 'knowledge.articleAttachments') return [...window.savedOriginals]
            if (action === 'knowledge.source') return {...(payload.id === 'created-source' ? window.createdSource : window.savedSource)}
            if (action === 'knowledge.import') {
              if (window.failSourceCreate) throw new Error('新建保存失败，请重试')
              window.createdSource = {...payload,id:'created-source',bytes:payload.text.length}
              return {id:'created-source'}
            }
            if (action === 'knowledge.editSource') {
              window.sourceSaveCalls.push(payload)
              if (window.failSourceSave) throw new Error('保存失败，请重试')
              Object.assign(window.savedSource, payload)
              window.savedOriginals = window.savedOriginals.filter(file => !payload.removeOriginalAttachmentIds?.includes(file.id))
              return {id:source.id}
            }
            throw new Error(action)
          }
          createApp({render:()=>h(PersonalKnowledgePage,{page,connected:true})}).use(createApplicationPinia()).mount(container)
        }
        window.showNoteLibrary = () => {
          const container = document.createElement('main')
          document.getElementById('app').replaceChildren(container)
          const newline = String.fromCharCode(10)
          const notes = [{id:'existing-note',title:'已有笔记',category:'knowledge',section:'学习',date:'2026-12-27',text:['# 已有笔记','','## 正文小节','','**原始重点**'].join(newline),formattedMarkdown:['# 已有笔记','','## 整理结果','','**格式化重点**'].join(newline)}]
          window.noteCalls = []
          window.failNoteSave = false
          transport.request = async (action, payload) => {
            window.noteCalls.push({action,payload})
            if (action === 'knowledge.embeddingStatus') return {active:true}
            if (action === 'knowledge.models' || action === 'editor.models') return []
            if (action === 'knowledge.status') return {models:[],settings:{dailyEnabled:false,dailyTime:'21:00',modelId:''},sources:[],documents:notes.map(note=>({...note}))}
            if (action === 'knowledge.document') return {...notes.find(note=>note.id===payload.id)}
            if (action === 'knowledge.editNote' || action === 'knowledge.createNote') {
              if (window.failNoteSave) throw new Error('保存失败，请重试')
              const existing = notes.find(note=>note.id===payload.id)
              const saved = {...payload,id:existing?.id || 'created-note',category:existing?.category || payload.category,date:'2026-12-27',text:payload.markdown}
              if (existing) Object.assign(existing,saved)
              else notes.push(saved)
              return {id:saved.id,images:[]}
            }
            throw new Error(action)
          }
          createApp({render:()=>h(PersonalKnowledgePage,{page:'notes',connected:true})}).use(createApplicationPinia()).mount(container)
        }
        window.showKnowledgeImport = (source) => {
          const container = document.createElement('main')
          document.getElementById('app').replaceChildren(container)
          const app = createApp({render: () => h(KnowledgeImport, {
            connected: true,
            busy: false,
            growth: true,
            source,
            sourceImages: !!source,
            onSave: (source, options) => {window.savedKnowledgeImport = source; window.savedKnowledgeImportOptions = options},
          })})
          app.use(createApplicationPinia())
          app.mount(container)
        }
        window.showSharedTaskPickers = (longLists) => {
          const container = document.createElement('main')
          document.getElementById('app').replaceChildren(container)
          const profileModel = ref('api-format-test')
          const profileAgent = ref('')
          const profileEffort = ref('')
          const editing = ref(false)
          const models = [
            {id:'api-format-test',label:'本地文本模型',efforts:[]},
            {id:'cli:codex2:reasoner',label:'推理模型',efforts:['low','high'],defaultEffort:'high'},
          ]
          preferences.promptCategories.categories.push({id:'prompt-life',name:'日常',instructions:'按事件整理'})
          if (longLists) {
            models.push(...Array.from({length:12}, (_, index) => ({id:'extra-'+index,label:'测试模型 '+index})))
            preferences.promptCategories.categories.push(...Array.from({length:12}, (_, index) => ({
              id:'extra-agent-'+index,name:'测试智能体 '+index,instructions:'按事件整理',
            })))
          }
          window.formatModelRequests = 0
          window.readFixtureFormatModels = async () => models
          window.setFixtureEditorConnection = status => { transport.status.value = status }
          transport.request = async (action, payload) => {
            if (action === 'editor.models') {
              window.formatModelRequests++
              return window.readFixtureFormatModels()
            }
            if (action === 'editor.format') {
              window.formatSelection = payload
              return {html:'<p>已整理的正文</p>'}
            }
            throw new Error(action)
          }
          createApp({render:()=>h('section',[
            h(TaskModelPicker,{label:'分析模型',models,model:profileModel.value,effort:profileEffort.value,agent:profileAgent.value,
              onModel:id=>{profileModel.value=id},onEffort:effort=>{profileEffort.value=effort},onAgent:id=>{profileAgent.value=id}}),
            h('button',{onClick:()=>{editing.value=true}},'打开资料编辑'),
            h(FormDialog,{visible:editing.value,title:'编辑资料',onClose:()=>{editing.value=false}},{
              default:()=>h(AppRichTextEditor,{initialMarkdown:'这是待整理的资料。',label:'资料正文'}),
            }),
          ])}).use(state).provide(taskModelPickerActions,{
            configureModels:()=>{window.managePicker='models'},manageAgents:()=>{window.managePicker='agents'},
          }).mount(container)
        }
        window.showImageFormatting = (withReference, data, size) => {
          const container = document.createElement('main')
          document.getElementById('app').replaceChildren(container)
          const surface = ref()
          const note = ref('fixture-note')
          const preview = ref(false)
          const imageId = '597e18ce-c0c4-42cf-8e87-0922a2effc13'
          const uploads = new Map()
          let sequence = 0
          window.imageRequests = []
          let completed = false
          let savedImages = []
          let imageTask
          window.openFixtureImageEditor = (id) => { note.value = id }
          window.finishFixtureImageTask = () => { completed = true }
          window.formattedNote = null
          transport.status.value = 'connected'
          transport.request = async (action, payload) => {
            if (action === 'editor.models') return [{id:'format',label:'文本模型'}]
            if (action === 'knowledge.noteImage') return {data}
            if (action === 'device.status') return {capabilities:['attachment.upload']}
            if (action === 'editor.format') {
              window.imageFormatRequest = payload
              const target = withReference ? 'data-note-image="1" ' : ''
              return {html: '<h2>排版后的介绍</h2><p><img ' + target + 'data-note-generate="根据正文画出示意图" data-note-count="2"></p>'}
            }
            if (action === 'attachment.begin') {
              const id = 'upload-' + ++sequence
              uploads.set(id, payload)
              return {id}
            }
            if (action === 'attachment.chunk') {
              const file = uploads.get(payload.id)
              file.data = payload.data
              return {offset:file.size}
            }
            if (action === 'attachment.finish') return {...uploads.get(payload.id), id:payload.id, kind:'image'}
            if (action === 'attachment.cancel') {
              uploads.delete(payload.id)
              return {}
            }
            if (action === 'assistant.task.create') {
              completed = false
              const [job] = payload.jobs
              const reference = uploads.get(job.referenceId)
              window.imageRequests.push({
                prompt:job.prompt,count:job.count,model:payload.model.id,target:payload.target,
                ...(reference && {reference:reference.data}),
              })
              savedImages = Array.from({length:job.count}, (_, index) => ({
                id:'597e18ce-c0c4-42cf-8e87-0922a2effc1' + index,
                name:'配图 ' + (index + 1) + '.png', mime:'image/png', size,
              }))
              window.imageIndex = job.index
              imageTask = {id:payload.requestId,session:'image-session',status:'running'}
              return imageTask
            }
            if (action === 'assistant.task.read') {
              if (payload.target) {
                return payload.target.id === 'fixture-note' && !completed ? imageTask ?? null : null
              }
              return {id:payload.id,session:'image-session',status:completed ? 'completed' : 'running',
                ...(completed && {result:{kind:'richText.images',images:{[window.imageIndex]:savedImages}}})}
            }
            throw new Error(action)
          }
          createApp({render:()=>h('section',[
            note.value && h(KnowledgeNoteEditor,{
              key:note.value, ref:surface, noteId:note.value, preview:preview.value,
              initialText:['待整理正文', ...(completed && note.value === 'fixture-note' ? savedImages.map(({id}) => '![截图](./' + id + ')') : [])].join('\\n\\n'),
              images:completed && note.value === 'fixture-note' ? savedImages : withReference ? [{id:imageId,name:'参考图.png',mime:'image/png',size}] : [],
              readonly:false, disabled:false,
            }),
            h('button',{onClick:()=>{preview.value=!preview.value}},'切换测试预览'),
            h('button',{onClick:async()=>{
              const draft = surface.value.draft()
              const files = await draft.upload()
              window.formattedNote = {markdown:draft.markdown,keepImages:draft.keepImages,files}
            }},'保存测试笔记'),
          ])}).use(createApplicationPinia()).provide(openImageTaskKey, (session) => { window.openedImageTask = session }).mount(container)
        }
        window.showFileImagePreview = (source) => {
          const container = document.createElement('main')
          const visible = ref(true)
          document.getElementById('app').replaceChildren(container)
          createApp({render:()=>h(WebPageReader,{visible:visible.value,file:true,loading:false,error:'',url:'/project/image.png',page:null,image:{source,name:'预览图片'},onClose:()=>{visible.value=false}})}).use(state).mount(container)
        }
        window.showOmniProgress = () => {
          const container = document.createElement('main')
          const tasks = [
            {id:'assistant', title:'需要在窄屏保持单行显示的会话标题'.repeat(3), status:'running', updatedAt:0, progress:'正在读取结果'},
            {id:'project', title:'项目目录', projectId:'project', conversation:'项目会话', status:'running', updatedAt:0, progress:''},
          ]
          container.className = 'omni-workspace'
          container.style.cssText = 'position:relative;height:600px'
          document.getElementById('app').replaceChildren(container)
          createApp({render:()=>h(OmniProgress,{open:true,tasks,busy:false})}).mount(container)
        }
        window.showMixedAnswer = (source, files = [], picture) => {
          const container = document.createElement('main')
          container.id = 'mixed-answer-test'
          container.style.cssText = 'max-width:880px;margin:auto;padding:12px;color:var(--neutral-dd);background:var(--surface-canvas)'
          document.getElementById('app').replaceChildren(container)
          window.uni.setClipboardData = ({data, success}) => {
            window.mixedCopied = data
            success()
          }
          window.uni.showToast = () => {}
          const {presentation} = conversationAnswer(source, files)
          const loadImage = async () => picture || 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
          createApp({render:()=>h(MixedAnswerContent,{answer:presentation,loadImage,onLink:url=>{window.mixedLink=url}})}).use(state).mount(container)
        }
        const assistantReply = ref(null)
        window.showAssistantMarkdown = (source, streaming = false) => {
          const {presentation} = streaming ? {} : conversationAnswer(source)
          assistantReply.value = {
            item:{id:'assistant-1',type:'agentMessage',text:source},
            projectId:'test',expanded:false,streaming,presentation,
          }
          if (!document.getElementById('assistant-markdown-test')) {
            const container = document.createElement('main')
            container.id = 'assistant-markdown-test'
            document.getElementById('app').replaceChildren(container)
            createApp({render:()=>h(MessageContent,assistantReply.value)}).use(state).mount(container)
          }
          return nextTick()
        }
        window.showAssistantSource = (source) => {
          const container = document.createElement('main')
          container.style.cssText = 'position:fixed;inset:0;display:flex'
          document.getElementById('app').replaceChildren(container)
          const provider = 'api-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
          const active = {id:'cli:codex:gpt-6.2-sol',effort:''}
          const startedAt = Date.now() - 12000
          const client = {
            state:ref({turns:[
              {id:'old',session:'assistant',model:{id:'',effort:''},text:'旧消息',reply:'旧回复',startedAt,completedAt:startedAt + 1000},
              {id:'cli',session:'assistant',model:active,text:'CLI 消息',reply:'CLI 回复',startedAt,completedAt:startedAt + 2000},
              {id:'api',session:'assistant',model:{id:provider + ':qwen:8b',effort:''},text:'API 消息',startedAt},
            ]}),
            owner:ref(0),context:ref(null),compacting:ref(false),saving:ref(false),uploading:ref(false),
            session:ref('assistant'),displayName:ref('小R'),draft:ref(''),
            sessionError:ref(''),error:ref(''),active:ref(active),fallback:ref(active),
            pickerModels:ref([]),attachments:{files:ref([]),error:ref(''),uploading:ref(false),picking:ref(false)},
          }
          const connections = [{id:provider,name:source,type:'codex'}]
          createApp({render:()=>h(AssistantPage,{
            client, connections, supported:true, connected:true, singleScreen:true,
            compact:false, knowledgeChanging:false, tools:false, promptChoices:[], promptDisabled:false,
          })}).use(createApplicationPinia()).mount(container)
        }
        window.showChatList = (source, structured, modelDetails, options = {}) => {
          const container = document.createElement('main')
          container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column'
          document.getElementById('app').replaceChildren(container)
          const mixed = ref(true)
          window.disableMixed = () => { mixed.value = false }
          const provider = 'api-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
          const liveThread = options.generated?.kind === 'imageView' ? useThreadStore(state) : undefined
          const thread = {
            id:'list-thread',projectId:'test',name:'列表测试',readOnly:false,
            turns:[{id:'turn-1',status:'completed',
              ...(modelDetails && {execution:{provider,model:modelDetails.model},durationMs:12000}),
              items:[
              {id:'answer',type:'agentMessage',text:source},
              {id:'structured',type:'agentMessage',text:structured},
              {id:'choice',type:'agentMessage',text:'你想选哪个？\\n\\n- 方案一\\n- 方案二'},
            ]}],
          }
          if (options.generated) {
            const { count, data, size, kind = 'imageGeneration' } = options.generated
            const files = Array.from({length:count}, (_, index) => ({
              id:'image-' + index, name:'生成图片.png', kind:'image', mime:'image/png', size,
            }))
            const [turn] = thread.turns
            turn.items = [
              ...files.map((file) => ({
                id:'tool-' + file.id, type:kind, status:'completed',
                text:'生成图片', attachments:[file],
              })),
              turn.items[0],
            ]
            const completed = presentConversationTurn(turn)
            if (liveThread) {
              thread.turns = [{
                ...turn, status:'inProgress',
                items:turn.items.map((item) => ({...item, attachments:undefined})),
              }]
              liveThread.current = thread
              window.completeFixtureImageTurn = () => liveThread.applyEvent({
                action:'turn.completed', payload:{ threadId:thread.id, turn:completed },
              })
            } else {
              thread.turns = [completed]
            }
            transport.request = async (action, payload) => {
              if (action === 'image.prepare' && payload.threadId === thread.id &&
                payload.projectId === thread.projectId) {
                return files.find(({id}) => payload.itemId === 'tool-' + id)
              }
              if (action !== 'attachment.read' || payload.projectId !== thread.projectId ||
                !files.some(({ id }) => id === payload.id)) throw new Error('unexpected image request')
              return {data, offset:size}
            }
          }
          createApp({render:()=>h(ChatStream,{
            thread:liveThread?.current ?? thread,busy:false,opening:false,diff:options.diff || '',
            revision:liveThread?.contentRevision ?? 0,mixedAnswerEnabled:mixed.value,
            singleScreen: options.singleScreen,
            connections:modelDetails && [{id:provider,name:modelDetails.source}],
          })}).use(state).mount(container)
        }
        const formulaSource = ref('')
        const formulaStreaming = ref(false)
        window.showFormula = (source, streaming = false) => {
          let container = document.getElementById('formula-test')
          if (!container) {
            container = document.createElement('div')
            container.id = 'formula-test'
            container.className = 'chat-viewport'
            container.style.cssText = 'width:100%;height:100vh;overflow:auto;padding:12px;box-sizing:border-box;color:var(--neutral-dd);background:var(--surface-canvas)'
            document.getElementById('app').replaceChildren(container)
            createApp({render:()=>h(H5MarkdownContent,{source:formulaSource.value,streaming:formulaStreaming.value,theme:preferences.themeMode})}).use(state).mount(container)
          }
          formulaSource.value = source
          formulaStreaming.value = streaming
        }
        window.setFormulaTheme = (theme) => {
          preferences.themeMode = theme
          document.documentElement.dataset.theme = theme
        }
        window.addPromptChoices = () => {
          preferences.promptCategories.categories.push(
            ...Array.from({length:12},(_,index)=>({
              id:'extra-'+index,name:'测试分类 '+index,instructions:'分类正文 '+index,
            })),
          )
        }
        window.enableSoulPreviewFixture = () => {
          window.previewSoulFixture = true
          preferences.promptCategories.categories.push({
            id:'prompt-review',name:'代码审查',instructions:'审查代码',
          })
        }
        const settingsVisible = ref(false)
        const scheduleVisible = ref(false)
        const collapsedTools = ref(false)
        const featuresVisible = ref(false)
        const dedicatedMcp = ref()
        const scheduleEffect = ref('default')
        const scheduleBlockedProvider = ref()
        window.setScheduleLoginRequired = required => { scheduleBlockedProvider.value = required ? 'codex' : undefined }
        window.openScheduleFixture = effect => { scheduleEffect.value = effect; scheduleVisible.value = true }
        const savedSchedules = []
        const scheduleUploads = new Map()
        window.scheduleRuns = 0
        window.scheduleSave = null
        window.scheduleRemovals = []
        window.scheduleRemoveError = false
        const scheduleRequest = async (action, input) => {
          if (action === 'taskSchedules.create') {
            window.scheduleSave = input
            savedSchedules.push({ ...input, revision: 1, enabled: true, nextAt: input.at, runs: [], provider:'codex', attachments:input.attachmentIds.map(id=>scheduleUploads.get(id)) })
          }
          if (action === 'taskSchedules.run') window.scheduleRuns++
          if (action === 'taskSchedules.remove') {
            window.scheduleRemovals.push(input)
            if (window.scheduleRemoveError) throw new Error('删除失败，请重试')
            const index = savedSchedules.findIndex(({ id, revision }) => id === input.id && revision === input.revision)
            if (index < 0) throw new Error('任务已变化，请刷新后重试')
            savedSchedules.splice(index, 1)
          }
          return { timeZone: 'Asia/Shanghai', calendarYears:[2026,2027], customDates:true, attachmentScope:'task-schedule-attachments', tasks: savedSchedules }
        }
        const settingsSection = ref('appearance')
        const resourceMonitor = {status:ref({enabled:true,intervalSeconds:5}),saving:ref(false),error:ref('')}
        const screenshot = {supported:ref(false),enabled:ref(false),requesting:ref(false),error:ref('')}
        const model = [{id:'gpt-6.2-sol',name:'GPT-6.2 Sol',efforts:['medium','high'],defaultEffort:'high',isDefault:true}]
        const settingsConnected = ref(false)
        const skills = useSkillManagement(() => settingsVisible.value && settingsConnected.value, () => 'fixture')
        window.connectSettings = () => { settingsConnected.value = true }
        window.openDockerSettingsFixture = () => {
          settingsConnected.value = true
          settingsSection.value = 'computer'
          settingsVisible.value = true
        }
        const pet = { available:true, visible:true, customSkin:false, activeSkinId:'', skins:[], name:'小码', enabled:true, scale:'100', color:'#7CF5CA', opacity:100, layer:'top', glowColor:'#83C4FF', glowEnabled:true, blinkEnabled:true, motionEnabled:true }
        let petUpload
        window.openDesktopPetSettingsFixture = () => {
          settingsConnected.value = true
          settingsSection.value = 'desktopPet'
          settingsVisible.value = true
        }
        const soulSettings = new Map()
        const geminiUpdate = {provider:'gemini',installed:false,installable:true,current:'',latest:'0.71.1',available:false,updating:false,restartRequired:false,error:''}
        transport.request = async (action, payload) => {
          if (scheduleVisible.value && action === 'device.status') return {capabilities:['attachment.upload']}
          if (payload?.projectId === 'task-schedule-attachments') {
            if (action === 'attachment.begin') {
              const id = String(scheduleUploads.size + 1)
              scheduleUploads.set(id, {id,name:payload.name,mime:payload.mime,size:payload.size,kind:payload.mime.startsWith('image/')?'image':'file'})
              return {id}
            }
            if (action === 'attachment.chunk') return {offset:payload.offset + atob(payload.data).length}
            if (action === 'attachment.finish') return scheduleUploads.get(payload.id)
          }
          if (window.skillRequest && new RegExp('^settings.skills$|^settings.skill[A-Z]').test(action)) return window.skillRequest(action, payload)
          if (action === 'turn.start') window.promptTurn = payload
          if (action === 'soul.agentSettings') {
            const { agentId, settings } = payload
            const current = soulSettings.get(agentId) ?? {
              enabled:true, level:'low', retentionDays:null,
              saveOn:['messageAccepted','turnCompleted'], showSaveNotice:true,
            }
            if (settings) soulSettings.set(agentId, {...current, ...settings})
            return {...(soulSettings.get(agentId) ?? current)}
          }
          if (action === 'settings.status' && settingsSection.value === 'computer') return {dockerAvailable:true, proxyConfigurationAvailable:true}
          if (action === 'device.desktopPetStatus') return {...pet}
          if (action === 'device.configureDesktopPet') return {...Object.assign(pet, payload)}
          if (action === 'device.desktopPetSkin') {
            if (payload.stage === 'begin') {
              petUpload = {id:'skin-' + (pet.skins.length + 1), name:payload.name.slice(0,-4)}
              return {id:petUpload.id}
            }
            if (payload.stage === 'chunk') return {}
            if (payload.stage === 'sample') return {name:'小码.zip'}
            if (payload.stage === 'finish') {
              pet.skins = [...pet.skins,petUpload]
              pet.activeSkinId = petUpload.id
            }
            if (payload.stage === 'select') pet.activeSkinId = payload.skinId
            if (payload.stage === 'reset') pet.activeSkinId = ''
            if (payload.stage === 'delete') {
              pet.skins = pet.skins.filter((skin) => skin.id !== payload.skinId)
              if (pet.activeSkinId === payload.skinId) pet.activeSkinId = ''
            }
            pet.customSkin = Boolean(pet.activeSkinId)
            return {...pet}
          }
          if (action === 'cli.checkUpdates' || action === 'cli.updateStatus') return [geminiUpdate]
          if (action === 'cli.update') {
            window.cliDownload = payload.provider
            return [{...geminiUpdate,updating:true}]
          }
          return {}
        }
        let imported = false
        const pluginProjectId = ref('p')
        const pluginThreadId = ref('t')
        window.setPluginDraft = (projectId) => {
          pluginProjectId.value = projectId
          pluginThreadId.value = undefined
        }
        window.pluginThreadProjects = []
        const preparePluginThread = async (projectId) => {
          window.pluginThreadProjects.push(projectId)
          pluginThreadId.value = 'plugin-thread'
        }
        let mcpEnabled = innerWidth !== 320
        window.mcpStartRequests = 0
        const mcpPlugin = () => ({
          manifest:{id:'17',name:'MCP 连接',version:'0.1.0'},
          enabled:mcpEnabled,status:mcpEnabled ? 'ready' : 'disabled',builtin:true,
        })
        let mcpPage = 'home'
        const mcpViews = ${JSON.stringify(
          Object.fromEntries(
            [false, true].flatMap((drawer) => ['home', 'tools', 'repair-settings'].map((kind) => [
              (drawer ? 'drawer-' : '') + kind,
              connectionView(
                [
                  {
                    id: 'api',
                    name: '接口工作台',
                    enabled: true,
                    disabledTools: [],
                  },
                  {
                    id: 'diagnostics',
                    name: '本地异常自动捕获',
                    enabled: true,
                    disabledTools: [],
                    automation: { projectId: 'diagnostics-project' },
                  },
                ],
                new Map([
                  [
                    'api',
                    {
                      state: {
                        status: 'ready',
                        tools: [
                          { name: 'read_api', description: mcpDescription },
                        ],
                      },
                    },
                  ],
                ]),
                { kind, id: 'api', policy: defaultRepairPolicy },
                undefined,
                'sample-project',
                undefined,
                '示例项目',
                [{ id: 'diagnostics-project', name: 'html 测试' }],
                drawer,
              ),
            ])),
          ),
        )}
        const request = async (action, input) => {
          if (action === 'plugins.view' && input?.pluginId === '0') {
            window.schedulerViewScope = { projectId:input.projectId, threadId:input.threadId }
          }
          if(action === 'plugins.list') {
            return [...Array.from({length:35},(_,index)=>({manifest:{id:String(index<17?index:index+1),name:index ? '业务工具 '+index : '定时发送',version:'0.1.0'},enabled:true,status:'ready',builtin:true})),mcpPlugin(),...(imported?[{manifest:{id:'warehouse',name:'仓储',version:'1'},enabled:false,status:'disabled'}]:[])]
          }
          if (input?.pluginId === '17') {
            if (action === 'plugins.enable') {
              window.mcpStartRequests++
              if (window.delayToggle) await new Promise(resolve => { window.finishToggle = resolve })
              mcpEnabled = input.enabled
              window.pluginChanged?.({action:'plugins.changed'})
              return [mcpPlugin()]
            }
            if (action === 'plugins.view') {
              window.mcpViewScope = { projectId:input.projectId, threadId:input.threadId }
            }
            if (action === 'plugins.invoke') { mcpPage = input.action in mcpViews ? input.action : 'home' }
            return mcpViews[(input.module === 'mcp' ? 'drawer-' : '') + mcpPage]
          }
          if(action === 'plugins.install.begin') {return {id:'upload'}}
          if(action === 'plugins.install.chunk') {return {offset:input.offset+atob(input.data).length}}
          if(action === 'plugins.install.finish') {imported=true;return []}
          if(action === 'plugins.remove' && input.pluginId === 'warehouse') {imported=false;return []}
          return {title:'定时发送',composerDraftField:'text',acceptAttachments:true,fields:[{key:'text',label:'消息',type:'textarea',value:'明天整理本周销售数据',required:true},{key:'at',label:'发送时间',type:'datetime',value:'2030-01-02T03:04:00Z',required:true},{key:'name',label:'名称',type:'text',value:'API Workbench'},{key:'url',label:'服务地址',type:'text',value:'http://127.0.0.1:47821/mcp'},{key:'token',label:'Bearer 令牌',type:'secret'},{key:'timeout',label:'调用超时（秒）',type:'text',value:'180'}],actions:[{id:'create',label:'定时发送'}],cards:[]}
        }
        createApp({render:()=>h('div',{class:'workspace' + (innerWidth < 700 ? ' compact' : ''),style:'height:100dvh'},[
          h('div',{class:'workspace-main'},[
            h('header',{class:'workspace-header with-plugins'},[
              h('button',{class:'icon-button menu-toggle visible'},[h(Icon,{name:'menu',size:20})]),
              h('div',{class:'header-copy'},'会话'),
              h('div',{class:'header-actions'},[
                h('div',{class:'header-metrics',role:'group','aria-label':'状态指标'},[
                  h('button',{class:'icon-button header-metric-button quota-trigger'},[h(Icon,{name:'quota',size:18}),h('span',{class:'quota-percent'},'44%')]),
                  h(Battery,{connected:true,compact:innerWidth < 700,snapshot:{status:'available',percent:51,charging:false,pluggedIn:true,updatedAt:Date.now()}}),
                  h(Temperature,{connected:true,compact:innerWidth < 700,now:Date.now(),snapshot:{status:'available',celsius:43,sensors:[],alertCelsius:60,recoveryCelsius:55,updatedAt:Date.now()}}),
                  h(Memory,{compact:innerWidth < 700,snapshot:headerResource.value,onOpen:()=>resourceVisible.value = true}),
                ]),
                h('button',{class:'icon-button'},[h(Icon,{name:'plus',size:18})]),
                h('div',{class:'header-tool-actions'},[
                  h('button',{class:'icon-button', 'aria-label':'打开工具抽屉',onClick:()=>outlet.value.toggle()},[h(Icon,{name:'plugin',size:18})]),
                  h('button',{class:'icon-button','aria-label':'收起的功能',onClick:()=>collapsedTools.value=true},[h(Icon,{name:'menu',size:18})]),
                  h('button',{class:'icon-button settings-trigger','aria-label':'打开设置',onClick:()=>{settingsSection.value='appearance';settingsVisible.value=true}},[h(Icon,{name:'settings',size:18})])
                ])
              ])
            ]),
            innerWidth >= 1100 && (preferences.rightPanel.memory || preferences.rightPanel.prompts) ? h('div',{class:'workspace-right-anchor'},[h(RightPanel,{
              memoryCollapsed:preferences.rightPanel.memoryCollapsed,
              promptsCollapsed:preferences.rightPanel.promptsCollapsed,
              showMemory:preferences.rightPanel.memory,
              snapshot:headerResource.value,
              promptChoices:preferences.rightPanel.prompts ? preferences.promptCategories.categories : undefined,
              promptCategory:preferences.threadPromptCategory('t'),
              defaultPromptCategory:preferences.promptCategories.activeId,
              soulProgress:window.previewSoulFixture && preferences.threadPromptCategory('t') === 'prompt-review'
                ? {date:'2026-11-29',title:'审查后的下一步'} : null,
              onCollapse:(section,collapsed)=>{preferences.rightPanel[section]=collapsed},
              onOpenResources:()=>{resourceVisible.value=true},
              onOpenPromptSettings:()=>{settingsSection.value='instructions';settingsVisible.value=true},
              onSelectPrompt:(id)=>preferences.setThreadPromptCategory('t',id),
            })]) : null,
            h('div',{class:'test-chat'},[h('span',{class:'test-diff'},'1 个文件已更改')]),
            h('div',{class:'test-composer'},[
              h('span','输入消息'),
              h('div',{class:'test-prompt-model'},[
                h(ModelControls,{
                  models:model, model:model[0].id, effort:'high', fast:false, disabled:false,
                  promptChoices:preferences.promptCategories.categories.map(({id,name})=>({id,name})),
                  promptCategory:preferences.threadPromptCategory('t'),
                  defaultPromptCategory:preferences.promptCategories.activeId,
                  onSelectPrompt:(id)=>preferences.setThreadPromptCategory('t',id),
                  onManagePrompts:()=>{settingsSection.value='instructions';settingsVisible.value=true}
                }),
                h('button',{'aria-label':'提交测试问题',onClick:()=>startTurn({projectId:'p',threadId:'t',text:'测试问题'})},'发送')
              ]),
            ])
          ]),
          h(Outlet,{ref:outlet,connected:true,agentKey:'fixture',projectId:pluginProjectId.value,projectName:'示例项目',threadId:pluginThreadId.value,threadName:pluginThreadId.value && '测试会话',disabled:!pluginProjectId.value,prepareThread:preparePluginThread,draft:draft.value,draftAttachments:draftAttachments.value,request,subscribe:listener=>{window.pluginChanged=listener;return ()=>{window.pluginChanged=undefined}}}),
          h(TaskSchedules,{open:scheduleVisible.value,connected:true,agentKey:'fixture',effect:scheduleEffect.value,blockedProvider:scheduleBlockedProvider.value,request:scheduleRequest,onClose:()=>scheduleVisible.value=false}),
          h(Outlet,{ref:dedicatedMcp,dedicated:'17',dedicatedTitle:'MCP 连接',connected:true,agentKey:'fixture',projectId:'sample-project',request,subscribe:()=>()=>{}}),
          h(FormDialog,{visible:collapsedTools.value,title:'收起的功能',onClose:()=>collapsedTools.value=false},{default:()=>h('div',{class:'collapsed-feature-actions'},[
            h('button',{onClick:()=>{collapsedTools.value=false;dedicatedMcp.value.toggle()}},'MCP 连接'),
            h('button',{onClick:()=>{collapsedTools.value=false;featuresVisible.value=true}},'功能清单'),
            h('button',{onClick:()=>{collapsedTools.value=false;scheduleVisible.value=true}},'定时任务'),
          ])}),
          featuresVisible.value ? h('div',{class:'omni-overlays traditional-features-overlay'},[h('div',{class:'omni-side-panels'},[h(OmniFeatures,{open:true,disabled:false,managementAvailable:true,onClose:()=>featuresVisible.value=false})])]) : null,
          h(ResourceDetails,{visible:resourceVisible.value,snapshot:resourceSnapshot,readProcesses,onClose:()=>resourceVisible.value=false}),
          h(FormDialog,{
            visible:settingsVisible.value,class:'settings-dialog',title:'设置',scrollBody:false,escapeEnabled:!skills.mode.value,onClose:()=>settingsVisible.value=false,
          },{default:()=>h(UserSettings,{
            visible:settingsVisible.value, initialSection:settingsSection.value, connected:settingsConnected.value, screenshot,
            settings:preferences.userSettings,promptCategories:preferences.promptCategories,
            battery:{status:'available',percent:74,charging:true},
            rightPanel:preferences.rightPanel, resourceMonitor,
            mixedAnswerEnabled:preferences.mixedAnswerEnabled, conciseAnswerEnabled:preferences.conciseAnswerEnabled,
            skillManagement:window.skillRequest ? skills : undefined,
            onToggleConciseAnswer:enabled=>{preferences.conciseAnswerEnabled=enabled},
            onUpdateRightPanel:(section,enabled)=>{preferences.rightPanel[section]=enabled},
            onSave:(settings,automatic,categories)=>{
              preferences.$patch((state)=>{
                state.userSettings=settings
                if(categories) state.promptCategories=categories
              })
              if(!automatic) settingsVisible.value=false
            },
          })}),
          h(SkillEditorDialog,{management:skills}),
          h(AppDialog),
        ])}).use(state).mount('#app')
      `,
    },
    bundle: true,
    write: false,
    format: 'iife',
    loader: { '.png': 'dataurl', '.svg': 'dataurl' },
    alias: {
      '@': resolve(mobile, 'src'),
      vue: resolve(
        root,
        'node_modules/@dcloudio/uni-h5-vue/dist/vue.runtime.esm.js',
      ),
      pinia: resolve(root, 'node_modules/pinia/dist/pinia.mjs'),
    },
    define: {
      'process.env.NODE_ENV': '"test"',
      'import.meta.env.VITE_CODER_RELEASE': '"0"',
      __VUE_OPTIONS_API__: 'true',
      __VUE_PROD_DEVTOOLS__: 'false',
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
      __UNI_FEATURE_WXS__: 'false',
    },
    plugins: [
      {
        name: 'plugin-drawer-fixture',
        /** 编译真实组件，用 img 对接浏览器中的 uni image 展示层。
         * @param builder 当前测试的 esbuild 编译器。
         */
        setup(builder) {
          builder.onLoad(
            { filter: new RegExp('\\.svg\\?raw$') },
            async ({ path }) => ({
              contents: await readFile(path.slice(0, -4), 'utf8'),
              loader: 'text',
            }),
          )

          // The fixture already includes this stylesheet through the shared style compiler.
          builder.onLoad(
            { filter: new RegExp('[\\\\/]knowledge\\.scss$') },
            () => ({
              contents: '',
            }),
          )

          // Native Markdown is outside this browser fixture.
          builder.onResolve({ filter: new RegExp('^mp-html\\/') }, () => ({
            path: 'native-markdown',
            namespace: 'h5-fixture',
          }))

          builder.onLoad(
            {
              filter: new RegExp('^native-markdown$'),
              namespace: 'h5-fixture',
            },
            () => ({
              contents: 'export default {}',
            }),
          )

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

              if (path.endsWith('PluginFields.vue')) {
                source = source
                  .replace('<input', '<UniInput')
                  .replace(
                    new RegExp('<\\/script>'),
                    "import { Input as UniInput } from '@dcloudio/uni-h5'\n</script>",
                  )
              }

              if (path.endsWith('TaskSchedules.vue')) {
                source = source
                  .replace('<textarea', '<UniTextarea')
                  .replace(
                    new RegExp('<\\/script>'),
                    "import { Textarea as UniTextarea } from '@dcloudio/uni-h5'\n</script>",
                  )
              }

              const { descriptor } = parse(source)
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

                if (
                  path.endsWith('AppDateTimePicker.vue') ||
                  path.endsWith('PluginFields.vue')
                ) {
                  const previousPlatform = process.env.UNI_PLATFORM

                  try {
                    process.env.UNI_PLATFORM = 'h5'

                    const result = postcss([uniPostcssPlugin()]).process(
                      compiled.code,
                      { from: path },
                    )

                    styles.push(result.css)
                  } finally {
                    if (previousPlatform === undefined) {
                      delete process.env.UNI_PLATFORM
                    } else {
                      process.env.UNI_PLATFORM = previousPlatform
                    }
                  }
                } else {
                  styles.push(compiled.code)
                }
              }
              const compiled = compileScript(descriptor, {
                id,
                inlineTemplate: true,
                genDefaultAs: 'component',
              })
              let render = ''

              if (!descriptor.scriptSetup && descriptor.template) {
                const template = compileTemplate({
                  source: descriptor.template.content,
                  filename: path,
                  id,
                })

                assert.deepEqual(template.errors, [])

                render = '\n' + template.code + '\ncomponent.render = render;'
              }

              return {
                contents:
                  compiled.content +
                  render +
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

let compiledFixture

/** 启动回归测试所用浏览器，退出测试时关闭实例。
 * @param context 当前测试上下文。
 */
async function launchBrowser(context) {
  const browser = await chromium.launch({
    headless: true,
    args: ['--enable-unsafe-swiftshader'],
    ...(process.env.CODER_TEST_BROWSER
      ? { executablePath: process.env.CODER_TEST_BROWSER }
      : process.platform === 'win32'
        ? { channel: 'msedge' }
        : {}),
  })

  context.after(() => browser.close())

  return browser
}

/** 打开指定宽度和配色的工作区浏览器测试页面。
 * @param browser 当前浏览器实例。
 * @param width 视口宽度。
 * @param theme 工作区配色。
 * @param hasTouch 是否模拟触摸设备。
 * @param origin 测试页面来源，访问系统剪贴板时使用回环地址。
 */
async function openFixturePage(browser, width, theme, hasTouch = false, origin = 'http://plugins.test') {
  const pageFixture = await (compiledFixture ??= fixture())
  const height = width === 900 ? 520 : 800
  const page = await browser.newPage({ viewport: { width, height }, hasTouch })
  const errors = []

  page.setDefaultTimeout(5000)

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      errors.push(msg.text())
    }
  })

  page.on('pageerror', (error) => {
    errors.push(error.message)
  })

  await page.route(origin + '/static/icons/**', async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1)

    assert.match(name, new RegExp('^[a-z\\d-]+\\.svg$'))

    await route.fulfill({
      contentType: 'image/svg+xml',
      body: await readFile(resolve(mobile, 'src/static/icons', name)),
    })
  })

  await page.route(origin + '/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html class="theme-${theme}" data-theme="${theme}"><meta charset="utf-8"><style>${pageFixture.css}
        body{margin:0}.test-chat{display:flex;flex:1;align-items:flex-end;justify-content:center}.test-diff{margin-bottom:8px}.test-composer{height:110px;width:min(680px,calc(100% - 24px));margin:0 auto 12px;border-radius:20px;background:var(--surface-composer);display:flex;flex-direction:column;justify-content:space-between}.test-prompt-model{align-self:flex-end;display:flex;align-items:center;gap:8px}.prompt-category-scroll,.prompt-editor-scroll,.settings-scroll{display:block;overflow-y:auto}
      </style><div id="app"></div></html>`,
    }),
  )

  await page.goto(origin + '/')

  await page.addScriptTag({ content: pageFixture.script })

  return { page, errors, height }
}

test(
  '知识库已有笔记默认只读预览，编辑保存重开及新建流程正常',
  { timeout: 90000 },
  async (context) => {
    const browser = await launchBrowser(context)

    for (const width of [390, 1200]) {
      const { page, errors } = await openFixturePage(
        browser,
        width,
        'dark',
        true,
      )

      await page.evaluate(() => window.showNoteLibrary())

      await page.getByRole('button', { name: '已有笔记', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '已有笔记', exact: true })

      await dialog.getByRole('heading', { name: '整理结果' }).waitFor()

      await page.waitForFunction(() =>
        getComputedStyle(document.querySelector('.knowledge-preview')).opacity === '1',
      )

      assert.equal(
        await dialog.locator('.rich-text-preview strong').textContent(),
        '格式化重点',
      )

      assert.equal(
        await dialog
          .locator('input, textarea, [contenteditable="true"]')
          .count(),
        0,
      )

      assert.equal(
        await page.evaluate(() =>
          document.activeElement.matches(
            'input, textarea, [contenteditable="true"]',
          ),
        ),
        false,
      )

      assert.ok(
        await dialog.evaluate((element) => {
          const bounds = element.getBoundingClientRect()

          return (
            bounds.left >= 0 &&
            bounds.right <= innerWidth &&
            bounds.top >= 0 &&
            bounds.bottom <= innerHeight &&
            element.scrollWidth <= element.clientWidth + 1
          )
        }),
      )

      await mkdir(resolve(root, '.cache/knowledge-note-preview'), {
        recursive: true,
      })

      await page.screenshot({
        path: resolve(
          root,
          `.cache/knowledge-note-preview/preview-${width}.png`,
        ),
      })

      await dialog
        .getByRole('button', { name: '关闭已有笔记', exact: true })
        .click()

      await dialog.waitFor({ state: 'hidden' })

      assert.equal(
        await page.evaluate(
          () =>
            window.noteCalls.filter(({ action }) =>
              ['knowledge.editNote', 'knowledge.createNote'].includes(action),
            ).length,
        ),
        0,
      )

      await page.getByRole('button', { name: '已有笔记', exact: true }).click()

      await dialog
        .getByRole('button', { name: '继续编辑', exact: true })
        .click()
      const body = dialog.locator('.tiptap[contenteditable="true"]')

      await body.waitFor()

      assert.equal(await body.locator('strong').textContent(), '原始重点')

      await dialog
        .getByRole('textbox', { name: '条目标题', exact: true })
        .fill('更新后的笔记')

      await body.fill('更新正文与保存重试')

      await page.evaluate(() => {
        window.failNoteSave = true
      })

      await dialog
        .getByRole('button', { name: '保存并关闭', exact: true })
        .click()

      await dialog
        .getByRole('alert')
        .getByText('保存失败，请重试', { exact: true })
        .waitFor()

      assert.equal(await body.textContent(), '更新正文与保存重试')

      await page.evaluate(() => {
        window.failNoteSave = false
      })

      await dialog
        .getByRole('button', { name: '保存并关闭', exact: true })
        .click()

      await dialog.waitFor({ state: 'hidden' })

      await page
        .getByRole('button', { name: '更新后的笔记', exact: true })
        .click()
      const updated = page.getByRole('dialog', {
        name: '更新后的笔记',
        exact: true,
      })

      await updated
        .locator('.rich-text-preview')
        .getByText('更新正文与保存重试', { exact: true })
        .waitFor()

      assert.equal(
        await updated
          .locator('input, textarea, [contenteditable="true"]')
          .count(),
        0,
      )

      assert.equal(
        await page.evaluate(() =>
          document.activeElement.matches(
            'input, textarea, [contenteditable="true"]',
          ),
        ),
        false,
      )
      const saved = await page.evaluate(
        () =>
          window.noteCalls
            .filter(({ action }) => action === 'knowledge.editNote')
            .at(-1).payload,
      )

      assert.equal(saved.id, 'existing-note')

      assert.equal(saved.title, '更新后的笔记')

      assert.equal(saved.markdown, '## 更新正文与保存重试')

      assert.equal(saved.formattedMarkdown, undefined)

      await updated
        .getByRole('button', { name: '关闭更新后的笔记', exact: true })
        .click()

      await updated.waitFor({ state: 'hidden' })

      await page.getByRole('button', { name: '新增条目', exact: true }).click()
      const created = page.getByRole('dialog', {
        name: '新增条目',
        exact: true,
      })

      await created.locator('.tiptap[contenteditable="true"]').waitFor()

      await created
        .getByRole('textbox', { name: '条目标题', exact: true })
        .fill('新建验收笔记')

      await created.locator('.tiptap[contenteditable="true"]').fill('新建正文')

      await created
        .getByRole('button', { name: '保存并关闭', exact: true })
        .click()

      await created.waitFor({ state: 'hidden' })

      await page
        .getByRole('button', { name: '新建验收笔记', exact: true })
        .click()
      const reopened = page.getByRole('dialog', {
        name: '新建验收笔记',
        exact: true,
      })

      await reopened
        .locator('.rich-text-preview')
        .getByText('新建正文', { exact: true })
        .waitFor()

      assert.equal(
        await reopened
          .locator('input, textarea, [contenteditable="true"]')
          .count(),
        0,
      )

      assert.equal(
        await page.evaluate(
          () =>
            window.noteCalls.filter(
              ({ action }) => action === 'knowledge.createNote',
            ).length,
        ),
        1,
      )

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test(
  '定时任务窄屏抽屉可以填写保存并跟随主题特效',
  { timeout: 90000 },
  async (context) => {
    const browser = await launchBrowser(context)

    for (const [width, effect] of [
      [320, 'crystal'],
      [900, 'default'],
    ]) {
      const { page, errors } = await openFixturePage(browser, width, 'dark')

      if (width === 320) {
        await page.setViewportSize({ width, height: 480 })
      }

      await page.evaluate((value) => window.openScheduleFixture(value), effect)
      const drawer = page.getByRole('dialog', { name: '定时任务' })
      const create = drawer.getByRole('button', { name: '新建任务' })

      await create.click()
      const editor = page.getByRole('dialog', { name: '新建定时任务' })
      const save = editor.getByRole('button', { name: '保存任务' })

      assert.equal(
        await save.evaluate((element) => getComputedStyle(element).color),
        'rgb(255, 255, 255)',
      )

      assert.equal(
        await editor.evaluate((node) =>
          Boolean(node.closest('.omni-effects-crystal')),
        ),
        effect === 'crystal',
      )

      assert.ok(
        await editor.evaluate(
          (node) => node.scrollWidth <= node.clientWidth + 1,
        ),
      )

      await page.evaluate(() => {
        window.scheduleTransitions = []
        document.addEventListener(
          'transitionrun',
          ({ target, propertyName }) => {
            if (
              target.classList.contains('datetime-overlay') &&
              propertyName === 'opacity'
            ) {
              window.scheduleTransitions.push(
                target.classList.contains('shown') ? 'in' : 'out',
              )
            }
          },
        )
      })

      for (const part of ['日期', '时间']) {
        const trigger = editor.getByRole('button', {
          name: '日期时间：' + part,
        })
        const popup = page.getByRole('dialog', { name: '选择' + part })
        const overlay = page.locator('.datetime-overlay')

        await trigger.click()

        await page.waitForFunction(
          () => window.scheduleTransitions.at(-1) === 'in',
        )

        await page.waitForFunction(
          () =>
            getComputedStyle(document.querySelector('.datetime-overlay'))
              .opacity === '1',
        )

        const primary = popup.getByRole('button', {
          name: part === '日期' ? '今天' : '确定',
        })
        assert.equal(
          await primary.evaluate((node) =>
            Boolean(node.closest('.omni-effects-crystal')),
          ),
          effect === 'crystal',
        )
        assert.match(
          await primary.getAttribute('class'),
          /workspace-selection-surface/,
        )

        assert.ok(
          await popup.evaluate((element) => {
            const box = element.getBoundingClientRect()

            return (
              box.left >= 0 &&
              box.right <= innerWidth &&
              box.bottom <= innerHeight &&
              element.scrollWidth <= element.clientWidth + 1
            )
          }),
        )
        if (part === '日期') {
          await page.keyboard.press('Escape')
        } else {
          await popup.getByRole('button', { name: '关闭选择器' }).click()
        }

        await page.waitForFunction(
          () => window.scheduleTransitions.at(-1) === 'out',
        )
        await overlay.waitFor({ state: 'detached' })
        assert.equal(
          await trigger.evaluate(
            (element) => document.activeElement === element,
          ),
          true,
        )
      }

      assert.deepEqual(await page.evaluate(() => window.scheduleTransitions), [
        'in',
        'out',
        'in',
        'out',
      ])

      await editor.getByPlaceholder('整理项目笔记').fill('验收记录')
      const taskInput = editor.locator('uni-textarea.schedule-text textarea')
      const pasteHint = editor.getByText('可直接在任务输入框粘贴图片和文件', {
        exact: true,
      })

      await pasteHint.waitFor()

      assert.match(
        await pasteHint.getAttribute('class'),
        new RegExp('uni-textarea-placeholder'),
      )

      await taskInput.fill('汇总项目更新')

      await pasteHint.waitFor({ state: 'hidden' })

      assert.equal(
        await editor
          .getByRole('button', { name: new RegExp('添加图片|添加附件') })
          .count(),
        0,
      )

      await taskInput.evaluate((node) => {
        const clipboardData = new DataTransfer()
        const png = atob(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV9sAAAAASUVORK5CYII=',
        )
        clipboardData.items.add(
          new File(
            [Uint8Array.from(png, (byte) => byte.charCodeAt(0))],
            '参考.png',
            { type: 'image/png' },
          ),
        )
        clipboardData.items.add(
          new File(['测试附件'], '笔记.txt', { type: 'text/plain' }),
        )
        node.dispatchEvent(
          new ClipboardEvent('paste', {
            clipboardData,
            bubbles: true,
            cancelable: true,
          }),
        )
      })

      const removeImage = editor.getByRole('button', { name: '移除 参考.png' })

      await removeImage.scrollIntoViewIfNeeded()

      assert.ok(
        await removeImage.evaluate((button) => {
          const box = button.getBoundingClientRect()
          const strip = button.closest('.attachment-strip').getBoundingClientRect()
          const top = document.elementFromPoint(
            box.left + box.width / 2,
            box.top + 0.5,
          )

          return (
            box.top > strip.top &&
            box.right < strip.right &&
            button.contains(top)
          )
        }),
      )

      await editor.getByRole('button', { name: '移除 笔记.txt' }).waitFor()

      const repeat = width === 320 ? 'custom' : 'holiday'
      const initial = editor.getByRole('button', { name: '仅一次' })
      const selected = editor.getByRole('button', {
        name: repeat === 'custom' ? '自定义日期时间' : '节假日',
      })
      await editor.getByRole('button', { name: '法定工作日' }).waitFor()
      assert.equal(await initial.getAttribute('aria-pressed'), 'true')
      await selected.click()
      await page.mouse.move(0, 0)
      assert.equal(await selected.getAttribute('aria-pressed'), 'true')
      assert.equal(await initial.getAttribute('aria-pressed'), 'false')
      assert.ok((await selected.boundingBox()).height < (await save.boundingBox()).height)
      assert.equal(
        await selected.evaluate((node) => getComputedStyle(node).outlineStyle),
        'solid',
      )
      const background = (node) => {
        const style = getComputedStyle(node)

        return [style.backgroundColor, style.getPropertyValue('--liquid-glass-tint')]
      }

      assert.notDeepEqual(await selected.evaluate(background), await initial.evaluate(background))

      if (repeat === 'custom') {
        await editor.getByRole('button', { name: '再加一个时间' }).click()
        await save.click()
        await editor
          .getByRole('alert')
          .getByText('选择未来的执行时间', { exact: false })
          .waitFor()
        const extraDate = editor.getByRole('button', { name: '执行时间 2：日期' })
        const extraTime = editor.getByRole('button', { name: '执行时间 2：时间' })
        const normalDate = editor.getByRole('button', { name: '日期时间：日期' })
        assert.ok((await extraDate.boundingBox()).height < (await normalDate.boundingBox()).height)
        assert.equal((await extraDate.boundingBox()).height, (await extraTime.boundingBox()).height)
        await extraDate.click()
        const popup = page.getByRole('dialog', { name: '选择日期' })
        await popup.getByRole('button', { name: '下个月' }).click()
        await popup
          .getByRole('button', { name: new RegExp('^\\d{4}-\\d{2}-15$') })
          .click()
        await popup.waitFor({ state: 'hidden' })
        assert.ok(
          await editor.evaluate(
            (node) => node.scrollWidth <= node.clientWidth + 1,
          ),
        )
      }

      assert.ok(
        await save.evaluate(
          (node) =>
            Math.abs(
              node.getBoundingClientRect().right -
                node.parentElement.getBoundingClientRect().right,
            ) < 2,
        ),
      )

      await save.click()

      await drawer.getByText('验收记录').waitFor()
      const submitted = await page.evaluate(() => window.scheduleSave)
      const button = drawer.getByRole('button', { name: '立即执行' })

      assert.equal(submitted.repeat, repeat)
      if (repeat === 'custom') {
        assert.equal(submitted.dates.length, 2)
        assert.equal(submitted.at, submitted.dates[0])
        assert.ok(submitted.dates[1] > submitted.dates[0])
      }
      assert.deepEqual(submitted.attachmentIds, ['1', '2'])
      assert.ok(
        (await button.boundingBox()).height <
          (await create.boundingBox()).height,
      )

      await page.evaluate(() => window.setScheduleLoginRequired(true))
      assert.equal(await button.isDisabled(), true)
      assert.equal(await page.evaluate(() => window.scheduleRuns), 0)
      await drawer.getByText('请先登录或配置任务使用的模型接入').waitFor()

      await page.evaluate(() => window.setScheduleLoginRequired(false))
      await button.click()
      assert.equal(await page.evaluate(() => window.scheduleRuns), 1)

      const remove = drawer.getByRole('button', { name: '删除', exact: true })
      const confirm = page.getByRole('dialog', { name: '删除定时任务' })
      await remove.click()
      await confirm.getByText('验收记录', { exact: false }).waitFor()
      assert.ok(await page.locator('.schedule-card').isVisible())
      assert.ok((await confirm.boundingBox()).width <= 360)
      assert.ok((await confirm.boundingBox()).height < 260)
      await confirm.getByRole('button', { name: '取消' }).click()
      await confirm.waitFor({ state: 'hidden' })
      await drawer.getByText('验收记录').waitFor()
      assert.deepEqual(await page.evaluate(() => window.scheduleRemovals), [])

      await remove.click()
      await page.keyboard.press('Escape')
      await confirm.waitFor({ state: 'hidden' })
      await drawer.getByText('验收记录').waitFor()

      await page.evaluate(() => { window.scheduleRemoveError = true })
      await remove.click()
      const confirmRemove = confirm.getByRole('button', { name: '确认删除' })
      await confirmRemove.click()
      await confirm.getByRole('alert').getByText('删除失败，请重试').waitFor()
      assert.ok(await page.locator('.schedule-card').isVisible())
      await page.evaluate(() => { window.scheduleRemoveError = false })
      await confirmRemove.click()
      await confirm.waitFor({ state: 'hidden' })
      await drawer.getByText('暂无定时任务').waitFor()
      assert.deepEqual(await page.evaluate(() => window.scheduleRemovals), [
        { id: submitted.id, revision: 1 },
        { id: submitted.id, revision: 1 },
      ])

      await drawer.getByRole('button', { name: '关闭定时任务' }).click()

      await drawer.waitFor({ state: 'hidden' })

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test(
  '传统模式窄屏可打开收起的定时任务、独立 MCP 和功能清单',
  { timeout: 60000 },
  async (context) => {
    const browser = await launchBrowser(context)

    for (const width of [320, 390]) {
      const { page, errors } = await openFixturePage(browser, width, 'dark')

      await page.addStyleTag({
        path: resolve(mobile, 'src/pages/workspace/omni/omni.css'),
      })
      const trigger = page.getByRole('button', { name: '收起的功能' })
      const menu = page.getByRole('dialog', { name: '收起的功能' })

      assert.ok(
        await trigger.evaluate(
          (button) => button.getBoundingClientRect().right <= innerWidth,
        ),
      )
      await trigger.click()
      await menu.getByRole('button', { name: '定时任务' }).click()
      const schedule = page.getByRole('dialog', { name: '定时任务' })

      await schedule.getByRole('button', { name: '关闭定时任务' }).click()
      await schedule.waitFor({ state: 'hidden' })
      await trigger.click()
      await menu.getByRole('button', { name: 'MCP 连接' }).click()
      const mcp = page.getByRole('dialog', { name: 'MCP 连接' })

      if (width === 320) {
        await mcp.getByRole('button', { name: '启用并使用' }).click()
      }

      await mcp.getByRole('button', { name: '接口工作台' }).click()
      const service = page.getByRole('dialog', { name: '接口工作台' })

      await service.getByText('接入配置', { exact: true }).waitFor()
      await service.getByText('read_api', { exact: true }).waitFor()
      assert.ok(
        await service.evaluate(
          (node) => node.scrollWidth <= node.clientWidth + 1,
        ),
      )
      await service.getByRole('button', { name: '全部 MCP' }).click()
      await mcp.getByRole('button', { name: '关闭' }).click()
      await mcp.waitFor({ state: 'hidden' })
      await trigger.click()
      await menu.getByRole('button', { name: '功能清单' }).click()
      const features = page.getByRole('region', { name: '功能清单' })

      await features
        .getByRole('button', { name: '让小 R 创建定时任务' })
        .scrollIntoViewIfNeeded()
      assert.ok(
        await features.evaluate(
          (node) =>
            node.getBoundingClientRect().right <= innerWidth &&
            node.scrollWidth <= node.clientWidth + 1,
        ),
      )
      assert.deepEqual(errors, [])
      await page.close()
    }
  },
)

test('全能模式顶栏留出标题、路径和内存间距，窄屏两侧分行', { timeout: 90000 }, async (context) => {
  const browser = await launchBrowser(context)
  const { page, errors } = await openFixturePage(browser, 1434, 'dark')

  await page.route('https://api.github.com/repos/qglovehy/coder/releases/latest', (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: { tag_name: 'v0.0.0', draft: false, prerelease: false },
    }),
  )

  await page.addStyleTag({
    path: resolve(mobile, 'src/pages/workspace/omni/omni.css'),
  })

  await page.addStyleTag({
    path: resolve(mobile, 'src/styles/liquid-glass.css'),
  })

  await page.evaluate(() => window.showOmniHeader())
  const header = page.locator('.omni-header')
  const leading = header.locator('.omni-header-leading')
  const actions = header.locator('.omni-header-actions')
  const heading = {
    title: '当前会话的长标题'.repeat(20),
    status: '运行中',
    directory: 'D:\\Project\\' + 'Codex-Remote-MateXTS'.repeat(20),
    sessionMemory: '100.8 MiB',
  }

  for (const width of [1366, 768]) {
    await page.setViewportSize({ width, height: 800 })

    await page.evaluate(() => window.setFixtureOmniHeading({}))
    const baseline = await header.boundingBox()

    for (const props of [{ title: heading.title }, heading]) {
      await page.evaluate((props) => window.setFixtureOmniHeading(props), props)

      await leading.getByText(heading.title, { exact: true }).waitFor()
      const bounds = await header.boundingBox()
      const left = await leading.boundingBox()
      const right = await actions.boundingBox()

      if (!props.directory) {
        assert.equal(bounds.height, baseline.height)
      }

      assert.equal(right.y - bounds.y, 12)

      assert.equal(bounds.height, 12 + Math.max(left.height, right.height) + 16)

      assert.ok(left.x + left.width <= right.x)
    }
  }

  await page.setViewportSize({ width: 390, height: 800 })
  const narrowHeader = await header.boundingBox()
  const narrowLeading = await leading.boundingBox()
  const narrowActions = await actions.boundingBox()

  assert.ok(narrowLeading.y >= narrowActions.y + narrowActions.height)

  assert.equal(
    narrowHeader.y + narrowHeader.height - narrowLeading.y - narrowLeading.height,
    10,
  )

  assert.ok(narrowLeading.x + narrowLeading.width <= 390, JSON.stringify(narrowLeading))

  for (const width of [320, 390, 768, 1835]) {
    await page.setViewportSize({ width, height: 800 })
    const title = await leading.locator('.omni-thread-title').boundingBox()
    const path = await leading.locator('.omni-thread-path').boundingBox()
    const memory = await leading.locator('.omni-session-memory').boundingBox()

    assert.ok(
      path.y - (title.y + title.height) >= 4,
      `宽度 ${width} 的标题和路径间距`,
    )

    assert.ok(
      memory.y - (title.y + title.height) >= 4,
      `宽度 ${width} 的标题和内存间距`,
    )

    assert.ok(
      memory.x - (path.x + path.width) >= 12,
      `宽度 ${width} 的路径和内存间距`,
    )

    assert.ok(memory.x + memory.width <= width)
  }

  await page.setViewportSize({ width: 390, height: 800 })

  const network = leading.getByRole('button', { name: '查看上下行网速' })

  for (const theme of ['dark', 'light']) {
    for (const liquidGlass of [false, true]) {
      await page.evaluate(({ heading, theme, liquidGlass }) => {
        document.documentElement.classList.toggle('theme-light', theme === 'light')

        document.documentElement.classList.toggle('theme-dark', theme === 'dark')

        window.setFixtureOmniHeading({ ...heading, liquidGlass })
      }, { heading, theme, liquidGlass })

      const surfaces = await leading
        .locator('.desktop-network, .omni-session-memory')
        .evaluateAll((buttons) => buttons.map((button) => {
          const { backgroundColor, backgroundImage } = getComputedStyle(button)

          return { backgroundColor, backgroundImage }
        }))

      assert.deepEqual(surfaces[0], surfaces[1])

      assert.equal(
        await network.evaluate((button) => getComputedStyle(button).borderRadius),
        '6px',
      )

      if (liquidGlass) {
        assert.match(surfaces[0].backgroundImage, new RegExp('radial-gradient'))
      } else {
        assert.notEqual(surfaces[0].backgroundColor, 'rgba(0, 0, 0, 0)')
      }
    }
  }

  const dots = await leading.locator('.omni-header-indicator').evaluateAll((items) =>
    items.map((dot) => {
      const { backgroundColor, width, height } = getComputedStyle(dot)

      return { backgroundColor, width, height }
    }),
  )

  assert.equal(dots.length, 2)

  assert.deepEqual(dots[0], dots[1])

  const dot = await network.locator('.desktop-network-indicator').boundingBox()
  const networkBox = await network.boundingBox()

  assert.equal(networkBox.width, 104)

  assert.equal(dot.x - networkBox.x, 8)

  assert.equal(dot.y - networkBox.y, 8)

  await network.click()

  assert.equal(await page.evaluate(() => window.fixtureNetworkOpened), true)

  await page.setViewportSize({ width: 1366, height: 800 })

  await page.evaluate(() => window.setFixtureOmniHeading({ liquidGlass: true }))

  const singleLineDot = await network.locator('.desktop-network-indicator').boundingBox()
  const downloadBox = await network.locator('.desktop-network-down').boundingBox()

  assert.ok(
    Math.abs(
      singleLineDot.y + singleLineDot.height / 2 -
      (downloadBox.y + downloadBox.height / 2),
    ) < 0.5,
  )

  assert.deepEqual(errors, [])
})

test('聊天底部的回到最新和文件变更在宽窄窗口同排居中', async (context) => {
  const browser = await launchBrowser(context)
  const diff =
    'diff --git a/example.txt b/example.txt\n--- a/example.txt\n+++ b/example.txt\n@@ -1 +1 @@\n-before\n+after'

  for (const singleScreen of [false, true]) {
    for (const width of [320, 1080]) {
      const { page } = await openFixturePage(browser, width, 'dark')

      await page.evaluate(
        (options) =>
          window.showChatList('长回复\n\n'.repeat(150), '结尾', null, options),
        { diff, singleScreen },
      )

      const jump = page.getByRole('button', { name: '回到最新' })
      const changes = page.getByRole('button', { name: '查看文件变更' })

      await changes.waitFor()

      await page.locator('.chat-viewport').evaluate((element) => {
        element.scrollTop = 0

        element.dispatchEvent(new Event('scroll'))
      })

      await jump.waitFor()

      await jump.click({ trial: true })

      const left = await jump.boundingBox()
      const right = await changes.boundingBox()

      assert.ok(Math.abs(left.y - right.y) <= 1)

      assert.ok(left.x + left.width <= right.x)

      await changes.click()

      await page
        .getByRole('button', { name: '查看 example.txt 的变更' })
        .click()

      await page
        .getByRole('dialog')
        .getByText('+after', { exact: false })
        .waitFor()

      await page.keyboard.press('Escape')

      await page.getByRole('dialog').waitFor({ state: 'hidden' })

      await jump.click()

      await jump.waitFor({ state: 'hidden' })

      await changes.click({ trial: true })

      await page.close()
    }
  }
})

test(
  '会话回复的模型来源贴右并居中，窄屏长名称不会挤掉耗时',
  { timeout: 60000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const cases = [
      { width: 1580, model: 'gpt-6.2-sol', source: 'A6API' },
      {
        width: 320,
        model: 'gpt-6.2-sol-' + 'long-model-name-'.repeat(8),
        source: '自定义接入名称'.repeat(10),
      },
    ]

    for (const { width, model, source } of cases) {
      const { page, errors } = await openFixturePage(browser, width, 'dark')

      await page.evaluate(
        (details) => window.showChatList('回复正文', '另一段正文', details),
        { model, source },
      )

      const header = page.locator('.response-timing')
      const label = header.locator('.execution-source')

      await label.waitFor()

      assert.equal(await label.textContent(), source)

      assert.equal(await label.getAttribute('title'), source)

      const layout = await header.evaluate((element) => {
        const source = element.querySelector('.execution-source')
        const model = element.querySelector('.execution-label')
        const duration = element.querySelector('.turn-duration')
        const center = ({ top, height }) => top + height / 2
        const sourceBox = source.getBoundingClientRect()
        const modelBox = model.getBoundingClientRect()
        const durationBox = duration.getBoundingClientRect()

        return {
          rightGap: element.getBoundingClientRect().right - sourceBox.right,
          sourceOffset: center(sourceBox) - center(modelBox),
          durationOffset: center(durationBox) - center(modelBox),
          durationVisible:
            modelBox.right <= durationBox.left &&
            durationBox.right <= sourceBox.left &&
            duration.clientWidth === duration.scrollWidth,
          sourceClipped: source.scrollWidth > source.clientWidth,
          modelClipped: model.scrollWidth > model.clientWidth,
        }
      })

      assert.ok(Math.abs(layout.rightGap) < 1)

      assert.ok(Math.abs(layout.sourceOffset) < 1)

      assert.ok(Math.abs(layout.durationOffset) < 1)

      assert.equal(layout.durationVisible, true)

      assert.equal(layout.sourceClipped, width === 320)

      assert.equal(layout.modelClipped, width === 320)

      await page.evaluate((name) => window.showAssistantSource(name), source)

      const assistantHeaders = page.locator('.assistant .byline')
      const assistantLabel = assistantHeaders.last().locator('.execution-source')

      await assistantLabel.waitFor()

      assert.deepEqual(
        await assistantHeaders.locator('.execution-source').allTextContents(),
        ['Codex', source],
      )

      assert.equal(await assistantLabel.getAttribute('title'), source)

      assert.ok(
        await assistantHeaders.last().evaluate((element) => {
          const label = element.querySelector('.execution-source')
          const duration = element.querySelector('.turn-duration')

          return (
            Math.abs(element.getBoundingClientRect().right - label.getBoundingClientRect().right) < 1 &&
            duration.getBoundingClientRect().right <= label.getBoundingClientRect().left
          )
        }),
      )

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test(
  '记忆开关按智能体独立保存，切换后读回原状态',
  { timeout: 35000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const { page, errors } = await openFixturePage(browser, 1280, 'dark')
    const settings = page.getByRole('dialog', { name: '设置', exact: true })
    const fullStack = settings.getByRole('button', {
      name: new RegExp('^AI全栈'),
    })
    const review = settings.getByRole('button', {
      name: new RegExp('^代码审查'),
    })
    const memory = settings.getByRole('button', { name: '当前智能体记忆' })

    await page.evaluate(() => window.enableSoulPreviewFixture())

    await page.getByRole('button', { name: '打开设置' }).click()

    await settings.getByRole('button', { name: '智能体', exact: true }).click()

    assert.equal(await memory.isDisabled(), true)

    await page.evaluate(() => window.connectSettings())

    await fullStack.click()

    assert.equal(await memory.getAttribute('aria-pressed'), 'true')

    await memory.click()

    assert.equal(await memory.getAttribute('aria-pressed'), 'false')

    await review.click()

    assert.equal(await memory.getAttribute('aria-pressed'), 'true')

    await fullStack.click()

    assert.equal(await memory.innerText(), '记忆关闭')

    await memory.click()

    assert.equal(await memory.getAttribute('aria-pressed'), 'true')

    await review.click()

    await fullStack.click()

    assert.equal(await memory.innerText(), '记忆开启')

    assert.deepEqual(errors, [])
  },
)

test(
  'AI全栈恢复默认后保存并发送 V4.7 全文',
  { timeout: 35000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const { page, errors } = await openFixturePage(browser, 1280, 'dark')
    const settings = page.getByRole('dialog', { name: '设置', exact: true })
    const editor = settings.getByRole('textbox', { name: '智能体提示词' })

    await page.getByRole('button', { name: '打开设置' }).click()

    await settings.getByRole('button', { name: '智能体', exact: true }).click()
    const initial = await editor.inputValue()

    assert.match(initial, new RegExp('^# 全栈开发与验收 V4\\.7\\n'))

    await settings.screenshot({
      animations: 'disabled',
      path: resolve(root, '.cache/plugin-drawer-tests/default-prompt.png'),
    })

    await editor.fill('自定义内容')

    await settings.getByRole('button', { name: '恢复默认' }).click()

    assert.equal(await editor.inputValue(), initial)

    await settings.getByRole('button', { name: '保存设置' }).click()

    await page.getByRole('button', { name: '提交测试问题' }).click()

    assert.equal(
      await page.evaluate(() => window.promptTurn.settings.customInstructions),
      initial,
    )

    assert.deepEqual(errors, [])
  },
)

test(
  '添加智能体从空白提示词开始，保存后原智能体正文保持原样',
  { timeout: 35000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const { page, errors } = await openFixturePage(browser, 1043, 'dark')
    const settings = page.getByRole('dialog', { name: '设置', exact: true })
    const openSettings = page.getByRole('button', { name: '打开设置' })
    const agents = settings.getByRole('button', { name: '智能体', exact: true })
    const add = settings.getByRole('button', { name: '新增智能体' })
    const editor = settings.getByRole('textbox', { name: '智能体提示词' })
    const name = settings.getByRole('textbox', { name: '智能体名称' })
    const save = settings.getByRole('button', { name: '保存设置', exact: true })
    const original = settings.getByRole('button', {
      name: new RegExp('^AI全栈'),
    })
    const created = settings.getByRole('button', {
      name: '独立智能体',
      exact: true,
    })

    await openSettings.click()

    await agents.click()
    const originalInstructions = await editor.inputValue()

    assert.ok(originalInstructions.length > 0)

    await add.click()

    assert.equal(await editor.inputValue(), '')

    assert.equal(await original.getAttribute('aria-pressed'), 'false')

    assert.equal(
      await settings.getByRole('button', { name: '恢复默认' }).count(),
      0,
    )

    assert.equal(
      await settings.getByRole('button', { name: '当前智能体记忆' }).count(),
      0,
    )

    await settings.screenshot({
      animations: 'disabled',
      path: resolve(root, '.cache/plugin-drawer-tests/add-agent.png'),
    })

    await editor.fill('取消时丢弃的草稿')

    await settings.getByRole('button', { name: '取消', exact: true }).click()

    assert.equal(await editor.inputValue(), originalInstructions)

    await page.setViewportSize({ width: 390, height: 800 })

    await add.click()

    assert.equal(await name.inputValue(), '')

    assert.equal(await editor.inputValue(), '')

    await settings.screenshot({
      animations: 'disabled',
      path: resolve(root, '.cache/plugin-drawer-tests/add-agent-390.png'),
    })

    await editor.fill('新智能体自己的提示词')

    await save.click()

    await settings
      .getByRole('alert')
      .getByText('智能体名称需为 1–40 个字符')
      .waitFor()

    await name.fill('AI全栈')

    await save.click()

    await settings.getByRole('alert').getByText('智能体名称已存在').waitFor()

    assert.equal(await editor.inputValue(), '新智能体自己的提示词')

    await name.fill('独立智能体')

    await save.click()

    await settings.waitFor({ state: 'hidden' })

    await openSettings.click()

    await agents.click()

    assert.equal(await original.getAttribute('aria-pressed'), 'true')

    assert.equal(await editor.inputValue(), originalInstructions)

    await created.click()

    assert.equal(await editor.inputValue(), '新智能体自己的提示词')

    await add.click()

    assert.equal(await editor.inputValue(), '')

    await name.fill('稍后保存的智能体')

    await editor.fill('添加前填写的提示词')

    await settings.getByRole('button', { name: '添加', exact: true }).click()

    assert.equal(await editor.inputValue(), '添加前填写的提示词')

    await created.click()

    assert.equal(await editor.inputValue(), '新智能体自己的提示词')

    assert.deepEqual(errors, [])
  },
)

test(
  '工作区简要答复需要手动开启，关闭后恢复普通提交',
  { timeout: 90000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const { page, errors } = await openFixturePage(browser, 1024, 'dark')
    const settings = page.getByRole('dialog', { name: '设置', exact: true })
    const group = settings.getByRole('group', { name: '工作区' })
    const concise = group.getByRole('switch', { name: '简要答复' })
    const send = page.getByRole('button', { name: '提交测试问题' })

    await send.click()

    assert.equal(
      await page.evaluate(() => window.promptTurn.conciseAnswer),
      undefined,
    )

    await page.getByRole('button', { name: '打开设置' }).click()

    await settings.getByRole('button', { name: '功能', exact: true }).click()

    assert.deepEqual(
      await group
        .getByRole('switch')
        .evaluateAll((switches) =>
          switches.slice(-2).map((item) => item.getAttribute('aria-label')),
        ),
      ['混排答复', '简要答复'],
    )

    assert.equal(await concise.getAttribute('aria-checked'), 'false')

    await concise.press('Space')

    assert.equal(await concise.getAttribute('aria-checked'), 'true')

    await settings.getByRole('button', { name: '关闭设置' }).click()

    await send.click()

    assert.deepEqual(
      await page.evaluate(() => [
        window.promptTurn.conciseAnswer,
        window.promptTurn.presentationVersion,
      ]),
      [true, 1],
    )

    await page.getByRole('button', { name: '打开设置' }).click()

    await settings.getByRole('button', { name: '功能', exact: true }).click()

    assert.equal(await concise.getAttribute('aria-checked'), 'true')

    await concise.click()

    await settings.getByRole('button', { name: '关闭设置' }).click()

    await send.click()

    assert.equal(
      await page.evaluate(() => window.promptTurn.conciseAnswer),
      undefined,
    )

    assert.deepEqual(errors, [])
  },
)

test(
  '聊天生成图片统一用混排图片组件展示',
  { timeout: 90000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const image = await sharp({
      create: { width: 48, height: 64, channels: 3, background: '#3968a3' },
    })
      .png()
      .toBuffer()

    for (const [width, count, kind] of [
      [360, 1, 'imageGeneration'],
      [1024, 3, 'imageGeneration'],
      [1024, 3, 'imageView'],
    ]) {
      const { page, errors } = await openFixturePage(browser, width, 'dark')

      await page.evaluate(
        (generated) =>
          window.showChatList('图片已画好', '', undefined, { generated }),
        { count, data: image.toString('base64'), size: image.length, kind },
      )

      if (kind === 'imageView') {
        const thumbnails = page.locator('.message-image')

        await thumbnails.nth(count - 1).waitFor()

        await page.evaluate(() => window.completeFixtureImageTurn())

        await thumbnails.first().waitFor({ state: 'detached' })
      }

      const reply = page
        .locator('.agent-reply')
        .filter({ hasText: '图片已画好' })

      assert.equal(
        await reply.getByRole('list', { name: '图片组' }).count(),
        count > 1 ? 1 : 0,
      )

      assert.equal(await page.locator('.message-image').count(), 0)

      for (let index = 1; index <= count; index++) {
        const photo = reply.getByRole('button', {
          name: '查看原图：生成图片 ' + index,
        })

        await photo.evaluate((image) => image.decode())

        assert.equal(await photo.count(), 1)
      }

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test('混排卡片就绪前不显示空白代码框', { timeout: 90000 }, async (context) => {
  const browser = await launchBrowser(context)
  const { page, errors } = await openFixturePage(browser, 1000, 'dark')
  const reply = page.locator('.agent-reply')
  const json = JSON.stringify({
    type: 'summary',
    items: [{ label: '验证范围', value: '检查已完成', tone: 'success' }],
  })
  const block = '```coder-mixed-v1\n' + json + '\n```'

  for (const prose of ['', '页面已检查。\n\n']) {
    for (const fragment of [
      '```',
      '```coder-mi',
      '```coder-mixed-v1\n',
      block,
    ]) {
      await page.evaluate(
        (source) => window.showAssistantMarkdown(source, true),
        prose + fragment,
      )

      assert.equal(await reply.locator('pre').count(), 0)

      assert.equal(await reply.locator('.agent-message').count(), prose ? 1 : 0)

      assert.equal((await reply.innerText()).trim(), prose.trim())
    }

    await page.evaluate(
      (source) => window.showAssistantMarkdown(source),
      prose + block,
    )

    await reply.getByText('检查已完成', { exact: true }).waitFor()

    assert.equal(await reply.locator('pre').count(), 0)
  }

  assert.deepEqual(errors, [])
})

test(
  '会话正文和混排正文兼容中文双星号并保留字面星号',
  { timeout: 90000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const { page, errors } = await openFixturePage(browser, 360, 'dark')
    const source = [
      '- **正在运行时发送「引导」 **会跳过这次检索。',
      '- **检索条件：**只有命中才会加入上下文。',
      '',
      '> **处理方式：**保留引用。',
      '',
      '`**代码**` 和 \\*\\*字面星号\\*\\*',
    ].join('\n')

    for (const [text, streaming] of [
      [source, true],
      [source, false],
      [
        source +
          '\n\n```coder-mixed-v1\n{"type":"status","label":"已完成","tone":"success"}\n```',
        false,
      ],
    ]) {
      await page.evaluate(
        ([value, running]) => window.showAssistantMarkdown(value, running),
        [text, streaming],
      )
      const reply = page.locator('.agent-reply')

      await reply
        .locator('li strong')
        .getByText('正在运行时发送「引导」', { exact: true })
        .waitFor()

      assert.equal(
        await reply.locator('li strong').nth(1).textContent(),
        '检索条件：',
      )

      assert.equal(
        await reply.locator('blockquote strong').textContent(),
        '处理方式：',
      )

      assert.equal(await reply.locator('code').textContent(), '**代码**')

      assert.match(await reply.innerText(), new RegExp('\\*\\*字面星号\\*\\*'))
    }

    const inlineNotice = [
      '搜索结果只包含旅游页面。 ```coder-mixed-v1',
      '{"type":"notice","title":"未查到天气数据","text":"当前天气无法确认。","tone":"warning"}',
      '```',
    ].join('\n')

    await page.evaluate(
      (source) => window.showAssistantMarkdown(source),
      inlineNotice,
    )
    const reply = page.locator('.agent-reply')
    const notice = reply.locator('.app-notice.tone-warning')

    await notice.getByText('未查到天气数据', { exact: true }).waitFor()

    assert.match(await notice.innerText(), new RegExp('当前天气无法确认。'))

    assert.match(
      await reply.innerText(),
      new RegExp('搜索结果只包含旅游页面。'),
    )

    assert.doesNotMatch(await reply.innerText(), new RegExp('coder-mixed-v1'))

    assert.deepEqual(errors, [])

    await page.close()
  },
)

test(
  '混排聊天只用列表组件展示模型生成的结构化列表',
  { timeout: 90000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const source = [
      '我可以帮你处理这些事项。',
      '',
      '- **写代码：**修改项目代码',
      '- **桌面操作：**操作桌面应用',
      '',
      '> - 引用的清单',
      '',
      '- [查看文档](https://example.com)',
      '  - 附录',
      '',
      '~~~text',
      '- 原样保留的代码',
      '~~~',
    ].join('\n')
    const structured = [
      '```coder-mixed-v1',
      JSON.stringify({
        type: 'list',
        items: ['写代码：修复问题', '桌面操作：打开应用'],
      }),
      '```',
    ].join('\n')

    for (const width of [320, 1000]) {
      const { page, errors } = await openFixturePage(browser, width, 'dark')

      await page.evaluate(
        ([text, block]) => window.showChatList(text, block),
        [source, structured],
      )
      const list = page.locator('.agent-reply .app-list')
      const markdownList = page.locator('.agent-reply .markdown ul').filter({
        has: page.locator('strong', { hasText: '写代码：' }),
      })

      await list.waitFor()

      assert.deepEqual(await list.locator('li').allTextContents(), [
        '写代码：修复问题',
        '桌面操作：打开应用',
      ])

      await markdownList.getByText('修改项目代码').waitFor()

      await page
        .locator('.agent-reply blockquote li')
        .getByText('引用的清单')
        .waitFor()

      await page.getByRole('link', { name: '查看文档' }).waitFor()

      await page
        .locator('.agent-reply pre')
        .getByText('- 原样保留的代码')
        .waitFor()

      await page.locator('.message-choices').getByText('方案一').waitFor()

      await page.getByRole('button', { name: '查看原文' }).press('Enter')

      await list.waitFor({ state: 'hidden' })

      await page
        .locator('.agent-reply .markdown li')
        .getByText('桌面操作：打开应用')
        .waitFor()

      await page.getByRole('button', { name: '查看混排' }).press('Enter')

      await list.waitFor()

      await page.evaluate(() => window.disableMixed())

      await list.waitFor({ state: 'hidden' })

      await page
        .locator('.agent-reply .markdown li')
        .getByText('桌面操作：打开应用')
        .waitFor()

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test(
  '画像无序列表只保留外层底色和边框，内层用短线',
  { timeout: 90000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const source = [
      '## 背景与能力边界',
      '- **适用情境** 介绍项目经历时',
      '  - **怎么做** 说明自己参与的环节，区分个人贡献和团队成果。',
      '  - **例外** 有新材料时补充说明。',
      '  - **依据** [1] [2]',
    ].join('\n')

    for (const [width, theme] of [
      [320, 'light'],
      [1000, 'dark'],
    ]) {
      const { page, errors } = await openFixturePage(browser, width, theme)

      await page.evaluate((value) => window.showFormula(value), source)
      const preview = page.locator('#formula-test .markdown-html')
      const outer = preview.locator('ul > li').first()
      const nested = preview.locator('li ul > li')

      await outer.waitFor()

      assert.equal(await nested.count(), 3)

      assert.equal(
        await outer.evaluate(
          (el) => getComputedStyle(el).borderInlineStartWidth,
        ),
        '3px',
      )

      assert.notEqual(
        await outer.evaluate((el) => getComputedStyle(el).backgroundColor),
        'rgba(0, 0, 0, 0)',
      )

      assert.ok(
        await nested.evaluateAll((items) =>
          items.every((el) => {
            const style = getComputedStyle(el)
            const mark = getComputedStyle(el, '::before')

            return (
              style.backgroundColor === 'rgba(0, 0, 0, 0)' &&
              style.borderInlineStartWidth === '0px' &&
              style.listStyleType === 'none' &&
              mark.height === '2px' &&
              el.scrollWidth <= el.clientWidth
            )
          }),
        ),
      )

      assert.deepEqual(errors, [])
      const directory = resolve(root, '.cache/plugin-drawer-tests')

      await mkdir(directory, { recursive: true })

      await preview.screenshot({
        path: resolve(directory, `profile-list-${theme}.png`),
      })

      await page.close()
    }
  },
)

test(
  '混排答复的引用列表保留项目符号、链接和嵌套层级',
  { timeout: 90000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const markdown = [
      '> 您也可以自行查看：',
      '>',
      '> - [中国气象局](https://www.cma.gov.cn/)',
      '> - [天气网](https://www.weather.com.cn/)',
      '>   - 城市预报',
      '> - 手机自带的天气应用',
    ].join('\n')
    const source = `${markdown}\n\n\`\`\`coder-mixed-v1\n${JSON.stringify({
      type: 'list',
      items: ['输入城市', '查看气温和未来几天的天气变化，出门前留意降雨提醒'],
    })}\n\`\`\``

    for (const { width, theme } of [
      { width: 320, theme: 'light' },
      { width: 1000, theme: 'dark' },
    ]) {
      const { page, errors } = await openFixturePage(browser, width, theme)
      const answer = page.locator('#mixed-answer-test')

      await page.evaluate((input) => window.showMixedAnswer(input), source)

      const quote = answer.locator('blockquote')
      const list = quote.locator('ul').first()
      const nested = quote.locator('ul ul')
      const structured = answer.locator('.app-list')

      assert.equal(await list.locator(':scope > li').count(), 3)

      assert.equal(
        await list.evaluate(
          (element) => getComputedStyle(element).listStyleType,
        ),
        'disc',
      )

      assert.equal(
        await nested.evaluate(
          (element) => getComputedStyle(element).listStyleType,
        ),
        'circle',
      )

      assert.equal(
        await structured.evaluate(
          (element) => getComputedStyle(element).listStyleType,
        ),
        'none',
      )

      assert.equal(
        await structured
          .locator('.app-list-symbol[aria-hidden="true"]')
          .count(),
        2,
      )

      assert.equal(
        await structured
          .locator('li')
          .last()
          .evaluate((row) => getComputedStyle(row).borderTopWidth),
        '1px',
      )

      for (const row of [
        list.locator('li').first(),
        structured.locator('li').first(),
      ]) {
        const appearance = await row.evaluate((element) => {
          const style = getComputedStyle(element)

          return [style.borderInlineStartWidth, style.backgroundColor]
        })

        assert.deepEqual(appearance, ['0px', 'rgba(0, 0, 0, 0)'])
      }

      assert.equal(
        await quote.evaluate(
          (element) => getComputedStyle(element).borderInlineStartWidth,
        ),
        '2px',
      )

      const link = quote.getByRole('link', { name: '中国气象局' })

      await link.focus()

      await page.keyboard.press('Enter')

      assert.equal(
        await page.evaluate(() => window.mixedLink),
        'https://www.cma.gov.cn/',
      )

      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth === innerWidth,
        ),
      )

      assert.deepEqual(errors, [])

      const directory = resolve(root, '.cache/plugin-drawer-tests')

      await mkdir(directory, { recursive: true })

      await answer.screenshot({
        path: resolve(directory, `mixed-answer-list-${theme}.png`),
      })

      const steps = [['打开设置', '选择城市'], ['保存设置']].map((items) =>
        [
          '```coder-mixed-v1',
          JSON.stringify({ type: 'steps', items }),
          '```',
        ].join('\n'),
      )

      await page.evaluate(
        (input) => window.showMixedAnswer(input),
        steps.join('\n\n确认城市后继续。\n\n'),
      )

      assert.deepEqual(
        await answer.locator('ol .app-list-number').allTextContents(),
        ['1', '2', '3'],
      )

      assert.equal(await answer.locator('ol').last().getAttribute('start'), '3')

      await answer.screenshot({
        path: resolve(directory, `mixed-answer-steps-${theme}.png`),
      })

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test(
  '混排图片组按容器换行并适配普通、玻璃和水晶效果',
  { timeout: 90000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const remote = 'https://images.example.test/wide.png'
    const portrait = 'https://images.example.test/tall.png'
    const caption = '第一行\n' + 'LongCaption'.repeat(25)
    const block = {
      type: 'imageGrid',
      images: [
        { assetId: 'first', alt: '本轮截图', caption },
        { url: remote, alt: '横向截图', caption: '网络图' },
        { url: portrait, alt: '纵向截图', caption: '第三张图' },
      ],
    }
    const source = ['```coder-mixed-v1', JSON.stringify(block), '```'].join(
      '\n',
    )
    const files = [{ id: 'first', kind: 'image' }]
    const wideImage = await sharp({
      create: { width: 400, height: 80, channels: 3, background: '#3968a3' },
    })
      .png()
      .toBuffer()
    const narrowImage = await sharp({
      create: { width: 80, height: 400, channels: 3, background: '#3968a3' },
    })
      .png()
      .toBuffer()

    for (const theme of ['light', 'dark']) {
      const { page, errors } = await openFixturePage(browser, 1024, theme)
      let attempts = 0

      await page.route(remote, (route) =>
        route.fulfill({
          contentType: 'image/png',
          body: ++attempts === 1 ? Buffer.from('invalid image') : wideImage,
        }),
      )

      await page.route(portrait, (route) =>
        route.fulfill({ contentType: 'image/png', body: narrowImage }),
      )

      await page.addStyleTag({
        path: resolve(mobile, 'src/styles/liquid-glass.css'),
      })

      await page.addStyleTag({
        path: resolve(mobile, 'src/pages/workspace/omni/omni.css'),
      })

      await page.evaluate(
        ({ source, files }) => {
          window.uni.createSelectorQuery = () => {
            let selected
            const query = {
              in: () => query,
              select: (selector) => {
                selected = document.querySelector(selector)

                return query
              },
              boundingClientRect: () => query,
              exec: (callback) => callback([selected?.getBoundingClientRect()]),
            }

            return query
          }

          window.showMixedAnswer(source, files)
        },
        { source, files },
      )

      const answer = page.locator('#mixed-answer-test')
      const grid = answer.getByRole('list', { name: '图片组' })
      const tiles = grid.getByRole('listitem')
      const remoteTile = tiles.nth(1)
      const remotePhoto = remoteTile.getByRole('button', {
        name: '查看原图：横向截图',
      })
      const retry = remoteTile.getByRole('button', { name: '重试' })

      await retry.waitFor()

      assert.equal(await tiles.count(), 3)

      assert.equal(await grid.locator('.mixed-photo').count(), 2)

      await retry.click()

      await remotePhoto.evaluate((image) => image.decode())

      assert.equal(attempts, 2)

      assert.equal(await grid.locator('.mixed-photo').count(), 3)

      assert.equal(
        await remotePhoto.evaluate(
          (image) => getComputedStyle(image).objectFit,
        ),
        'contain',
      )

      const firstCaption = tiles.first().locator('.mixed-thumbnail-caption')

      assert.equal(await firstCaption.innerText(), caption)

      for (const [width, columns] of [
        [1024, 3],
        [390, 2],
        [320, 1],
      ]) {
        await page.setViewportSize({ width, height: 800 })

        await answer.evaluate((element, width) => {
          element.style.maxWidth = Math.min(880, width - 24) + 'px'
        }, width)

        const positions = await tiles.evaluateAll((items) =>
          items.map((tile) => tile.getBoundingClientRect().top),
        )

        assert.equal(
          positions.filter((top) => top === positions[0]).length,
          columns,
        )

        assert.ok(
          await grid.evaluate(
            (element) => element.scrollWidth <= element.clientWidth,
          ),
        )
      }

      for (const [effect, filter] of [
        ['', 'none'],
        ['omni-effects', 'blur(8px) saturate(1.5)'],
        ['omni-effects omni-effects-glass', 'blur(16px) saturate(1.8)'],
        [
          'omni-effects omni-effects-glass omni-effects-crystal',
          'blur(16px) saturate(1.8)',
        ],
      ]) {
        await answer.evaluate((element, effect) => {
          element.className = 'workspace-main omni-workspace ' + effect
        }, effect)

        assert.equal(
          await remotePhoto.evaluate(
            (image) => getComputedStyle(image).backdropFilter,
          ),
          filter,
        )
      }

      await remotePhoto.press('Enter')
      const preview = page.locator('.attachment-preview')

      await preview.getByText('横向截图', { exact: true }).waitFor()

      await preview.getByRole('button', { name: '关闭图片预览' }).click()

      await preview.waitFor({ state: 'detached' })

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test(
  '混排答复支持工程内容、分支流程、资源清单、分配条和详情页签',
  { timeout: 90000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const blocks = [
      {
        type: 'workflow',
        language: 'bash',
        groups: [
          { title: '启动开发', text: 'npm run dev' },
          { title: '质量检查', text: 'npm run typecheck' },
        ],
      },
      {
        type: 'tree',
        items: [
          { name: 'apps/', depth: 0, description: '应用层' },
          { name: 'mobile/', depth: 1, description: '前端' },
          { name: 'components/', depth: 2, description: '组件' },
        ],
      },
      {
        type: 'table',
        headers: ['文件', '状态'],
        rows: [
          ['设计.md', '已复核'],
          ['验收.md', '待复核'],
        ],
      },
      {
        type: 'summary',
        items: [
          { label: '前端', value: '已通过', tone: 'success' },
          { label: '后端', value: '待核对', tone: 'warning' },
        ],
      },
      {
        type: 'notice',
        title: '验收提示',
        text: '请检查长内容的排版。',
        tone: 'warning',
      },
      { type: 'list', items: ['确认状态', '查看详情'] },
      { type: 'steps', items: ['查看表格', '核对结果'] },
      { type: 'quote', text: '按验收结果记录。', attribution: '测试记录' },
      { type: 'reminder', time: '明天 09:00', text: '查看验收记录' },
      { type: 'link', label: '项目文档', url: 'https://example.invalid/' },
      { type: 'status', label: '待验收', tone: 'warning' },
      { type: 'progress', label: '验收进度', value: 1, total: 2, unit: '项' },
      { type: 'toolSteps', items: [{ label: '读取结果', state: 'verified' }] },
      {
        type: 'progressSteps',
        items: [{ text: '进行验收', state: 'running' }],
      },
      { type: 'checklist', items: [{ text: '检查样式', checked: true }] },
      {
        type: 'accordion',
        items: [{ title: '验收说明', text: '点击查看详细说明。' }],
      },
      {
        type: 'comparison',
        headings: ['明亮', '深色'],
        rows: [{ label: '可读性', values: ['通过', '通过'] }],
      },
      {
        type: 'metrics',
        items: [{ label: '文件数', value: 2, unit: '份' }],
      },
      {
        type: 'process',
        variant: 'cards',
        align: 'center',
        items: [
          { title: '输入需求', tone: 'info' },
          { title: '验证交付', description: '完成回归后验收', tone: 'success' },
        ],
      },
      {
        type: 'process',
        variant: 'list',
        items: [{ title: '第一阶段' }, { title: '第二阶段' }],
      },
      {
        type: 'resources',
        items: [
          {
            title: '工程说明',
            description: '查看命令和目录',
            url: './README.md',
            status: { label: '已更新', tone: 'success' },
          },
          { title: '验收清单', description: '包含测试证据' },
        ],
      },
      {
        type: 'allocation',
        unit: '分钟',
        items: [
          { label: '交互设计', value: 15 },
          { label: '业务验证', value: 30 },
          { label: '开发联调', value: 20 },
          { label: '回归验证', value: 15 },
          { label: '最终验收', value: 10 },
        ],
      },
      {
        type: 'tabs',
        title: '任务详情',
        subtitle: '任务 ID 920000199',
        badge: 'DATATASK',
        tabs: [
          {
            label: '概览',
            blocks: [
              { type: 'metric', label: '卫星编号', value: 'TS001', unit: null },
              { type: 'metric', label: '接收通道', value: 3, unit: null },
              { type: 'markdown', text: '### 基本信息' },
              {
                type: 'detail',
                items: [{ label: '消息 ID', value: '000649' }],
              },
              {
                type: 'timeline',
                events: [{ date: '13:55', text: '开始接收' }],
              },
            ],
          },
          { label: '完整字段', text: '兼容纯文字页签' },
        ],
      },
      {
        type: 'flowchart',
        nodes: [
          { id: 'start', label: '需求拆解', description: '定义验收目标' },
          { id: 'web', label: '前端开发', tone: 'info' },
          { id: 'service', label: '后端开发', tone: 'info' },
          { id: 'test', label: '测试联调', tone: 'warning' },
          { id: 'end', label: '最终验收', tone: 'success' },
        ],
        edges: [
          { from: 'start', to: 'web', label: null },
          { from: 'start', to: 'service', label: null },
          { from: 'web', to: 'test', label: null },
          { from: 'service', to: 'test', label: null },
          { from: 'test', to: 'start', label: '退回修复', feedback: true },
          { from: 'test', to: 'end', label: null },
        ],
      },
    ]
    const media = [
      {
        type: 'chart',
        kind: 'bar',
        labels: ['前端', '后端'],
        unit: '项',
        series: [{ name: '通过', values: [4, 2] }],
      },
      {
        type: 'image',
        assetId: 'first',
        alt: '验收截图',
        caption: '单张截图',
      },
      {
        type: 'carousel',
        slides: [
          { assetId: 'first', alt: '第一页截图', caption: '图一' },
          { assetId: 'second', alt: '第二页截图', caption: '图二' },
        ],
      },
    ]
    const fence = '```'
    const renderBlocks = (items) =>
      items
        .map(
          (block) =>
            fence + 'coder-mixed-v1\n' + JSON.stringify(block) + '\n' + fence,
        )
        .join('\n\n')
    const source =
      renderBlocks(blocks) + '\n\n## 图表与图片\n\n' + renderBlocks(media)
    const files = ['first', 'second'].map((id) => ({ id, kind: 'image' }))

    for (const { width, theme } of [
      { width: 320, theme: 'dark' },
      { width: 1024, theme: 'light' },
    ]) {
      const { page, errors } = await openFixturePage(browser, width, theme)
      const answer = page.locator('#mixed-answer-test')

      await page.evaluate(
        ({ source, files }) => window.showMixedAnswer(source, files),
        { source, files },
      )

      assert.equal(await answer.locator('.answer-workflow pre').count(), 2)

      await answer
        .locator('.answer-workflow .markdown-code-copy')
        .first()
        .focus()

      await page.keyboard.press('Enter')

      await page.waitForFunction(
        () => window.mixedCopied?.trim() === 'npm run dev',
      )

      const nesting = await answer
        .locator('.answer-tree-row')
        .evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().x))

      assert.ok(nesting[0] < nesting[1] && nesting[1] < nesting[2])

      assert.equal(await answer.locator('.answer-process-success').count(), 1)

      assert.equal(
        await answer
          .locator('.answer-process-centered .answer-process-copy')
          .first()
          .evaluate((element) => getComputedStyle(element).textAlign),
        'center',
      )

      assert.equal(
        await answer.locator('.answer-process-index').last().innerText(),
        '02',
      )

      await answer.getByRole('link', { name: '工程说明' }).click()

      assert.equal(await page.evaluate(() => window.mixedLink), './README.md')

      await answer
        .locator('.answer-allocation-total')
        .getByText('90 分钟')
        .waitFor()

      assert.equal(
        await answer
          .locator('.answer-allocation-bar')
          .first()
          .evaluate((bar) => bar.style.width),
        '50%',
      )

      const bar = await answer
        .locator('.answer-allocation-bar')
        .first()
        .boundingBox()
      const track = await answer
        .locator('.answer-allocation-track')
        .first()
        .boundingBox()

      assert.ok(
        bar.height > 0 && Math.abs(bar.width / track.width - 0.5) < 0.01,
      )

      await answer.getByRole('tabpanel').getByText('TS001').waitFor()

      assert.equal(
        await answer.getByRole('tabpanel').locator('.mixed-tab-metric').count(),
        2,
      )

      await answer.getByRole('tab', { name: '概览' }).focus()

      await page.keyboard.press('ArrowRight')

      await answer.getByRole('tabpanel').getByText('兼容纯文字页签').waitFor()

      await answer.getByRole('tab', { name: '概览' }).click()

      const flowchart = answer
        .locator('.mixed-figure')
        .filter({ hasText: '查看流程文字' })
      const chart = answer
        .locator('.mixed-figure')
        .filter({ hasText: '查看数据' })

      await flowchart.locator('canvas').waitFor()

      await chart.locator('canvas').waitFor()

      await answer.locator('[aria-label="查看原图：验收截图"]').waitFor()

      await answer.locator('.app-carousel-controls').getByText('图一').waitFor()

      for (const selector of [
        '.mixed-quote',
        '.mixed-reminder',
        '.mixed-link',
        '.answer-status',
        '.app-progress',
        '.mixed-tool-steps',
        '.progress-entry',
        '.answer-checklist',
        '.collapse-panel',
        '.answer-comparison',
        '.answer-metrics',
      ]) {
        await answer.locator(selector).first().waitFor()
      }

      await page.addStyleTag({
        path: resolve(mobile, 'src/styles/liquid-glass.css'),
      })

      await page.addStyleTag({
        path: resolve(mobile, 'src/pages/workspace/omni/omni.css'),
      })

      const surfaces = answer.locator(
        '.mixed-answer .workspace-surface-control',
      )

      assert.ok((await surfaces.count()) > 12)

      for (const [active, glass, filter] of [
        [false, false, 'none'],
        [true, false, 'blur(8px) saturate(1.5)'],
        [true, true, 'blur(16px) saturate(1.8)'],
      ]) {
        await answer.evaluate(
          (element, [active, glass]) => {
            element.classList.add('workspace-main', 'omni-workspace')

            element.classList.toggle('omni-active', active)

            element.classList.toggle('omni-effects', active)

            element.classList.toggle('omni-effects-glass', glass)
          },
          [active, glass],
        )

        assert.deepEqual(
          await surfaces.evaluateAll((items) => [
            ...new Set(
              items.map((item) => getComputedStyle(item).backdropFilter),
            ),
          ]),
          [filter],
        )

        assert.equal(
          await answer
            .locator('.mixed-block')
            .first()
            .evaluate((block) => getComputedStyle(block).backgroundImage),
          'none',
        )

        assert.equal(
          await answer
            .locator('.answer-detail-row')
            .first()
            .evaluate((row) => getComputedStyle(row).backgroundImage),
          'none',
        )

        assert.notEqual(
          await answer
            .locator('.mixed-header')
            .first()
            .evaluate((header) => getComputedStyle(header).backgroundColor),
          await answer
            .locator('.mixed-row:not(.mixed-header)')
            .first()
            .evaluate((row) => getComputedStyle(row).backgroundColor),
        )

        if (active) {
          const tones = await answer
            .locator('.answer-summary-item')
            .evaluateAll((cards) =>
              cards.map((card) => getComputedStyle(card).backgroundColor),
            )

          assert.equal(new Set(tones).size, 2)
        }
      }

      await flowchart.getByRole('button', { name: '放大查看' }).click()

      const dialog = answer.getByRole('dialog', { name: '流程图' })

      await dialog.waitFor()

      const backdrop = await answer
        .locator('.app-form-dialog-backdrop')
        .boundingBox()

      assert.equal(backdrop.width, width)

      await dialog.getByRole('button', { name: '关闭流程图' }).click()

      await answer
        .locator('.app-form-dialog-backdrop')
        .waitFor({ state: 'detached' })

      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth === innerWidth,
        ),
      )

      if (theme === 'dark') {
        const directory = resolve(root, '.cache/plugin-drawer-tests')

        await mkdir(directory, { recursive: true })

        await answer.screenshot({
          path: resolve(directory, 'mixed-answer-320.png'),
        })
      }

      await answer.getByRole('button', { name: '查看流程文字' }).click()

      await answer
        .getByText(new RegExp('测试联调 → 需求拆解（退回修复）'))
        .waitFor()

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test('旧版电脑端不显示搜索优化的执行按钮', { timeout: 90_000 }, async (context) => {
  const browser = await launchBrowser(context)
  const { page, errors } = await openFixturePage(browser, 1024, 'dark')

  await page.evaluate(() => window.showSearchOptimizationSettings(false))

  await page.getByText('更新电脑端后可使用搜索优化。').waitFor()

  assert.equal(await page.getByRole('button', { name: '开始优化' }).count(), 0)

  assert.deepEqual(errors, [])
})

test(
  '知识库首页用 SVG 显示资料操作，搜索优化按模型设置启动',
  { timeout: 90_000 },
  async (context) => {
    const browser = await launchBrowser(context)

    for (const width of [1366, 360]) {
      const { page, errors } = await openFixturePage(browser, width, 'dark')

      await page.addStyleTag({
        path: resolve(mobile, 'src/styles/liquid-glass.css'),
      })

      await page.evaluate(() => {
        document.documentElement.classList.add('omni-effects', 'omni-effects-glass')

        window.showSearchOptimizationSettings(true, 'overview')
      })

      const header = page.locator('.knowledge-page-header')
      const create = header.getByRole('button', { name: '新建资料', exact: true })
      const exportLibrary = header.getByRole('button', { name: '导出知识库' })
      const importLibrary = header.getByRole('button', { name: '导入知识库' })
      const optimize = header.getByRole('button', { name: '优化知识库搜索' })

      for (const [button, icon, label] of [
        [create, 'plus', ''],
        [exportLibrary, 'backup-download', '导出'],
        [importLibrary, 'backup-upload', '导入'],
        [optimize, 'fast', ''],
      ]) {
        const svg = button.locator(`img[src$="/${icon}.svg"]`)
        const loaded = await svg.evaluate(async (image) => {
          await image.decode()

          return image.naturalWidth > 0
        })
        const box = await button.boundingBox()

        assert.equal(loaded, true)

        assert.equal(await button.innerText(), label)

        assert.ok(box && box.x >= 0 && box.x + box.width <= width)
      }

      await header.screenshot({
        path: resolve(tmpdir(), 'coder-knowledge-overview-actions-' + width + '.png'),
      })

      await create.click()

      const createDialog = page.getByRole('dialog', { name: '新建资料' })

      await createDialog.getByRole('button', { name: '取消新建' }).click()

      await createDialog.waitFor({ state: 'hidden' })

      await exportLibrary.click()

      await page.getByText('正在导出…', { exact: true }).waitFor()

      await page.evaluate(() => window.finishKnowledgeExport())

      await page.getByText('已保存到电脑桌面 · 个人知识库.zip').waitFor()

      const choosing = page.waitForEvent('filechooser')

      await importLibrary.click()

      await (await choosing).setFiles({
        name: '个人知识库.zip',
        mimeType: 'application/zip',
        buffer: Buffer.from('fixture'),
      })

      const restoreDialog = page.getByRole('dialog', { name: '导入知识库' })

      await restoreDialog.getByRole('button', { name: '取消' }).click()

      await restoreDialog.waitFor({ state: 'hidden' })

      const start = page.getByRole('button', { name: '开始优化' })
      const picker = page.getByRole('dialog', { name: '搜索优化模型' })

      await optimize.click()

      await start.waitFor()

      assert.equal(await start.isDisabled(), true)

      assert.equal(await page.evaluate(() => window.searchOptimizationCalls), 0)

      await page
        .getByRole('button', { name: new RegExp('^搜索优化模型 · 未选择模型') })
        .click()

      await picker.getByRole('button', { name: '本地文本模型' }).click()

      await picker.getByRole('button', { name: '关闭模型选择' }).click()

      assert.equal(await start.isEnabled(), true)

      assert.equal(await page.evaluate(() => window.searchOptimizationCalls), 0)

      await page.evaluate(() => window.showKnowledgeOverview())

      await optimize.click()

      await page.getByText('正在统计待优化的资料…').waitFor()

      assert.deepEqual(await page.evaluate(() => window.searchOptimizationRequest), {
        modelId: 'api-11111111111111111111111111111111',
        destination: '本机接入 · 本地文本模型',
        confirmOnline: false,
      })

      await page.evaluate(() => window.showKnowledgeOverview())

      await optimize.click()

      await page.getByRole('button', { name: '停止优化', exact: true }).waitFor()

      assert.equal(await page.evaluate(() => window.searchOptimizationCalls), 1)

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test(
  '知识库设置统一搜索优化、模型选择和进度',
  { timeout: 90_000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const { page, errors } = await openFixturePage(browser, 1366, 'dark')

    await page.evaluate(() => window.showSearchOptimizationSettings())

    const trigger = page.getByRole('button', {
      name: new RegExp('^搜索优化模型 ·'),
    })
    const picker = page.getByRole('dialog', { name: '搜索优化模型' })
    const clear = page.getByRole('button', { name: '清除模型' })
    const selectedTrigger = page.getByRole('button', {
      name: '搜索优化模型 · 云端模型 · 日常',
      exact: true,
    })
    const fill = page.getByRole('button', { name: '开始优化' })
    const restore = page.getByRole('button', { name: '恢复原始分段和关键词' })

    await trigger.waitFor()

    await page
      .getByText('按主题整理片段，为每段补充搜索词和常用问法。')
      .waitFor()

    assert.equal(await page.getByText('资料分段', { exact: true }).count(), 0)

    assert.equal(await page.getByText('入库提词', { exact: true }).count(), 0)

    assert.equal(await fill.isDisabled(), true)

    assert.equal(await restore.isEnabled(), true)

    assert.equal(
      await page.evaluate(() => window.searchOptimizationSettings.indexTermsModelId),
      undefined,
    )

    await trigger.click()

    const local = picker
      .getByRole('group', { name: '本地模型' })
      .getByRole('button', { name: '本地文本模型' })
    const configure = picker.getByRole('button', { name: '配置模型' })

    await local.waitFor()

    assert.equal(await picker.getAttribute('aria-modal'), 'true')

    assert.equal(await configure.isVisible(), true)

    assert.equal(
      await local.getByText('本机接入', { exact: true }).isVisible(),
      true,
    )

    assert.equal(await local.locator('img[src$="/local-model.svg"]').count(), 1)

    const cloud = picker.getByRole('button', { name: '云端模型' })
    const cli = picker.getByRole('button', { name: '推理模型' })

    assert.equal(await cloud.isEnabled(), true)

    assert.equal(await cli.isEnabled(), true)

    await configure.click()

    await picker.waitFor({ state: 'hidden' })

    assert.equal(
      await page.evaluate(() => window.knowledgeModelSettingsOpened),
      true,
    )

    await trigger.click()

    await cli.click()

    await page.waitForFunction(
      () => window.searchOptimizationSettings.indexTermsModelId === 'cli:codex2:reasoner',
    )

    assert.equal(
      await page.evaluate(() => window.searchOptimizationSettings.indexTermsEffort),
      'high',
    )

    const effort = picker.getByRole('slider', { name: '思考强度' }).first()

    await effort.focus()

    await page.keyboard.press('Home')

    await page.waitForFunction(() => window.searchOptimizationSettings.indexTermsEffort === 'low')

    await picker.getByRole('button', { name: '日常', exact: true }).click()

    await page.waitForFunction(
      () => window.searchOptimizationSettings.indexTermsAgentId === 'prompt-life',
    )

    await page.evaluate(() => window.reopenSearchOptimizationSettings())

    await page.getByRole('button', {
      name: '搜索优化模型 · 推理模型 · 低 · 日常',
      exact: true,
    }).click()

    await cloud.click()

    await selectedTrigger.waitFor()

    await page.evaluate(() => window.reopenSearchOptimizationSettings())

    await selectedTrigger.waitFor()

    assert.equal(
      await page.evaluate(() => window.searchOptimizationSettings.indexTermsModelId),
      'api-22222222222222222222222222222222',
    )

    assert.equal(await page.evaluate(() => window.searchOptimizationSettings.indexTermsEffort), '')

    assert.equal(await page.evaluate(() => window.searchOptimizationCalls), 0)

    const snapshotReads = await page.evaluate(() => window.knowledgeStatusCalls)
    const daily = page.getByRole('switch', { name: '每天记录 Soul 进展' })
    const progress = page.getByRole('progressbar', { name: '已优化资料' })
    const consent = page.getByRole('dialog', { name: '使用线上模型优化搜索' })
    const stop = page.getByRole('button', { name: '停止优化', exact: true })
    const resume = page.getByRole('button', { name: '继续优化', exact: true })
    const stopDialog = page.getByRole('dialog', { name: '停止优化？' })

    await page.evaluate(() => window.showKnowledgeOverview())

    await page.getByRole('button', { name: '优化知识库搜索' }).click()

    await consent.getByRole('button', { name: '取消' }).click()

    assert.equal(await page.evaluate(() => window.searchOptimizationCalls), 0)

    await page.evaluate(() => window.showKnowledgeOverview())

    await page.getByRole('button', { name: '优化知识库搜索' }).click()

    await consent.getByRole('button', { name: '发送并优化' }).click()

    await page.getByText('正在统计待优化的资料…').waitFor()

    assert.deepEqual(await page.evaluate(() => window.searchOptimizationRequest), {
      modelId: 'api-22222222222222222222222222222222',
      destination: '云端接入 · 云端模型',
      confirmOnline: true,
    })

    await daily.click()

    await page.evaluate(() => window.setSearchOptimization({
      status: 'running', processed: 13, checked: 14, total: 20, failed: 1,
    }))

    await progress.waitFor()

    assert.equal(await progress.getAttribute('aria-valuenow'), '65')

    await page.getByText('13 / 20 份', { exact: true }).waitFor()

    await page.getByText('还有 6 份待处理。', { exact: true }).waitFor()

    await page.getByText('1 份优化失败，可在本次结束后重试。').waitFor()

    assert.equal(await daily.getAttribute('aria-checked'), 'true')

    assert.equal(await fill.count(), 0)

    assert.equal(await stop.isEnabled(), true)

    await stop.click()

    await stopDialog.getByText('已优化的资料会保留，下次开始时继续处理剩余资料。').waitFor()

    await stopDialog.getByRole('button', { name: '继续优化' }).click()

    await stopDialog.waitFor({ state: 'hidden' })

    await progress.waitFor()

    assert.equal(await page.evaluate(() => window.stopSearchOptimizationCalls), 0)

    await stop.click()

    await stopDialog.getByRole('button', { name: '停止优化', exact: true }).click()

    await page.getByText('已停止优化。已优化的 13 份资料会保留。本次有 1 份优化失败。', { exact: false }).waitFor()

    assert.deepEqual(await page.evaluate(() => window.stopSearchOptimizationRequest), {
      jobId: 'optimization-1',
    })

    await progress.waitFor({ state: 'hidden' })

    assert.equal(await resume.isEnabled(), true)

    assert.equal(await stop.count(), 0)

    await resume.click()

    await consent.getByRole('button', { name: '发送并优化' }).click()

    await page.getByText('正在统计待优化的资料…').waitFor()

    await page.evaluate(() => window.setSearchOptimization({
      status: 'running', processed: 13, checked: 13, total: 20,
    }))

    await page.getByText('13 / 20 份', { exact: true }).waitFor()

    await page.getByText('还有 7 份待处理。', { exact: true }).waitFor()

    await page.evaluate(() =>
      window.setSearchOptimization({
        status: 'failed', processed: 19, checked: 20, total: 20, failed: 1,
      }),
    )

    await page
      .getByText('已优化 19 份资料，1 份失败。可以重试未完成的资料。')
      .waitFor()

    assert.equal(await fill.isEnabled(), true)

    await fill.click()

    await consent.getByRole('button', { name: '发送并优化' }).click()

    await page.getByText('正在统计待优化的资料…').waitFor()

    await page.evaluate(() => window.setSearchOptimization({
      status: 'completed', processed: 20, checked: 20, total: 20,
    }))

    const complete = page.getByRole('dialog', { name: '优化完成', exact: true })

    await complete.getByText('已优化 20 份资料。', { exact: true }).waitFor()

    await complete.getByRole('button', { name: '知道了' }).click()

    await complete.waitFor({ state: 'hidden' })

    assert.equal(await page.evaluate(() => window.knowledgeStatusCalls), snapshotReads)

    assert.ok(await page.evaluate(() => window.searchOptimizationProgressReads >= 2))

    await fill.click()

    await consent.getByRole('button', { name: '发送并优化' }).click()

    await page.getByText('正在统计待优化的资料…').waitFor()

    await page.evaluate(() => window.setSearchOptimization({
      status: 'completed', processed: 0, checked: 0, total: 0,
    }))

    const empty = page.getByRole('dialog', { name: '无需优化', exact: true })

    await empty.getByText('当前资料已完成搜索优化。').waitFor()

    await empty.getByRole('button', { name: '知道了' }).click()

    await empty.waitFor({ state: 'hidden' })

    assert.equal(await page.evaluate(() => window.searchOptimizationCalls), 4)

    await page.evaluate(() => window.reopenSearchOptimizationSettings())

    await page
      .getByRole('status')
      .filter({ hasText: '当前资料已完成搜索优化。' })
      .waitFor()

    assert.equal(await empty.count(), 0)

    await page.setViewportSize({ width: 390, height: 844 })

    await selectedTrigger.click()

    await local.waitFor()

    const bounds = await picker.boundingBox()

    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390)

    assert.equal(await picker.getByRole('slider', { name: '思考强度' }).count(), 0)

    await picker.getByRole('button', { name: '关闭模型选择' }).click()

    await clear.click()

    await page
      .getByRole('button', { name: '搜索优化模型 · 未选择模型 · 日常' })
      .waitFor()

    assert.equal(await fill.isDisabled(), true)

    assert.equal(
      await page.evaluate(() => window.searchOptimizationSettings.indexTermsModelId),
      '',
    )

    await restore.click()

    await page.getByText('正在统计待恢复的资料…').waitFor()

    assert.equal(await restore.isDisabled(), true)

    assert.equal(await stop.count(), 0)

    await page.evaluate(() => window.setSearchOptimization({
      operation: 'restore', status: 'completed', processed: 2, checked: 2, total: 2,
    }))
    const restored = page.getByRole('dialog', { name: '恢复完成' })

    await restored.getByText('已恢复 2 份资料。').waitFor()

    await restored.getByRole('button', { name: '知道了' }).click()

    assert.equal(await page.evaluate(() => window.searchOptimizationCalls), 4)

    assert.deepEqual(errors, [])
  },
)

test(
  '资料导入移除视频链接入口，原文地址可随普通资料保存',
  { timeout: 90000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const url = 'https://www.bilibili.com/video/BV1AjH66gETc?p=2'

    for (const [width, theme] of [
      [360, 'dark'],
      [1024, 'light'],
    ]) {
      const { page, errors } = await openFixturePage(browser, width, theme)

      await page.evaluate(() => window.showKnowledgeImport())

      const editor = page.getByRole('textbox', { name: '资料内容' })
      const category = page.getByRole('button', {
        name: '选择分类',
        exact: true,
      })
      const save = page.getByRole('button', { name: '保存资料', exact: true })

      assert.equal(await save.isEnabled(), false)

      await category.click()

      await page.getByRole('option', { name: '其他', exact: true }).waitFor()

      assert.equal(
        await page
          .getByRole('option', { name: '视频链接', exact: true })
          .count(),
        0,
      )

      await page.getByRole('option', { name: '其他', exact: true }).click()

      assert.equal(
        await page.getByRole('button', { name: '获取内容并整理资料' }).count(),
        0,
      )

      assert.equal(
        await page
          .getByRole('button', { name: '添加附件', exact: true })
          .isVisible(),
        true,
      )

      await editor.fill(url)

      await save.click()

      const saved = await page.evaluate(() => window.savedKnowledgeImport)

      assert.equal(saved.type, 'other')

      assert.equal(saved.url, url)

      assert.equal(saved.text, '')

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test(
  '资料编辑快捷保存保留输入和编辑位置，标题链接同行且提示在操作区',
  { timeout: 90000 },
  async (context) => {
    const browser = await launchBrowser(context)

    /** Check the background and bottom buttons of the editor dialog.
     * @param dialog Source creation or editing dialog.
     */
    async function checkEditorAppearance(dialog) {
      const panel = dialog.locator(':scope > .workspace-surface-layer')
      const editor = dialog.locator('.knowledge-capture-editor')

      assert.equal(
        await editor.evaluate(
          (element) => getComputedStyle(element).backgroundImage,
        ),
        'none',
      )

      const editorLayer = editor.locator(':scope > .workspace-surface-layer')

      assert.equal(
        await editorLayer.evaluate((layer) => getComputedStyle(layer).display),
        'none',
      )

      assert.notEqual(
        await panel.evaluate(
          (layer) => getComputedStyle(layer).backgroundImage,
        ),
        'none',
      )

      const { bounds, dialogBounds } = await panel.evaluate((layer) => ({
        bounds: layer.getBoundingClientRect().toJSON(),
        dialogBounds: layer.parentElement.getBoundingClientRect().toJSON(),
      }))

      assert.ok(Math.abs(bounds.width - dialogBounds.width) <= 2)

      assert.ok(Math.abs(bounds.height - dialogBounds.height) <= 2)

      const actions = dialog.locator('.knowledge-capture-actions button')

      assert.equal(await actions.count(), 4)

      assert.ok(
        await actions.evaluateAll((buttons) =>
          buttons.every((button) => {
            const style = getComputedStyle(button)

            return (
              style.borderRadius ===
              style.getPropertyValue('--radius-pill').trim()
            )
          }),
        ),
      )
    }

    for (const width of [1366, 1024, 360]) {
      const { page, errors } = await openFixturePage(browser, width, 'dark')

      await page.addStyleTag({
        path: resolve(mobile, 'src/styles/liquid-glass.css'),
      })

      await page.evaluate((crystal) => {
        document.documentElement.classList.add(
          'omni-effects',
          'omni-effects-glass',
        )

        document.documentElement.classList.toggle(
          'omni-effects-crystal',
          crystal,
        )
      }, width >= 1024)

      await page.evaluate(() => window.showSourceLibrary())

      const toolbar = page.locator('.knowledge-source-toolbar')

      await toolbar
        .getByRole('button', { name: '新建资料', exact: true })
        .waitFor()
      const heights = await toolbar
        .locator('.knowledge-search, .select-trigger, .knowledge-icon-action')
        .evaluateAll((elements) =>
          elements.map((element) => element.getBoundingClientRect().height),
        )

      assert.deepEqual(heights, [44, 44, 44])

      await page.screenshot({
        path: resolve(tmpdir(), 'coder-source-toolbar-' + width + '.png'),
      })

      const sourceFilter = toolbar.getByRole('button', {
        name: '筛选资料类别',
        exact: true,
      })

      if (width === 1024) {
        await sourceFilter.click()

        await page
          .getByRole('option', { name: '文档资料', exact: true })
          .click()
      }
      const initialFilter = await sourceFilter.innerText()

      await page
        .getByRole('textbox', { name: '搜索资料', exact: true })
        .fill('资料标题示例')

      await toolbar
        .getByRole('button', { name: '新建资料', exact: true })
        .click()

      const createDialog = page.getByRole('dialog', {
        name: '新建资料',
        exact: true,
      })

      await createDialog.waitFor()

      await checkEditorAppearance(createDialog)

      const cancelImport = createDialog.getByRole('button', {
        name: '取消新建',
        exact: true,
      })

      assert.equal(
        await createDialog
          .locator('.source-heading .app-input-underline')
          .count(),
        2,
      )

      const categoryPicker = createDialog.getByRole('button', {
        name: '选择分类',
        exact: true,
      })
      const categoryPosition = await categoryPicker.boundingBox()
      const previewPosition = await createDialog
        .getByRole('button', { name: '预览', exact: true })
        .boundingBox()

      assert.ok(
        categoryPosition.x + categoryPosition.width <= previewPosition.x,
      )

      assert.ok(
        Math.abs(
          categoryPosition.y +
            categoryPosition.height / 2 -
            previewPosition.y -
            previewPosition.height / 2,
        ) < 1,
      )

      await categoryPicker.click()

      const categoryMenu = createDialog.getByRole('listbox', {
        name: '选择分类',
        exact: true,
      })

      await categoryMenu
        .locator('.select-option')
        .last()
        .scrollIntoViewIfNeeded()

      const menuBounds = await categoryMenu.boundingBox()
      const dialogBounds = await createDialog.boundingBox()

      assert.ok(
        menuBounds.x >= dialogBounds.x &&
          menuBounds.x + menuBounds.width <=
            dialogBounds.x + dialogBounds.width,
      )

      assert.ok(
        menuBounds.y >= dialogBounds.y &&
          menuBounds.y + menuBounds.height <=
            dialogBounds.y + dialogBounds.height,
      )

      assert.ok(menuBounds.y + menuBounds.height <= categoryPosition.y)

      assert.ok(
        Math.abs(menuBounds.x - categoryPosition.x) < 1,
        '分类菜单左边与触发按钮对齐',
      )

      assert.equal(
        await categoryMenu.evaluate((element) => {
          const box = element.getBoundingClientRect()

          return [box.left + 4, box.right - 4].every((x) =>
            element.contains(
              document.elementFromPoint(x, box.top + box.height / 2),
            ),
          )
        }),
        true,
      )

      await page.screenshot({
        path: resolve(tmpdir(), 'coder-source-category-' + width + '.png'),
      })

      await page.keyboard.press('Escape')

      await categoryMenu.waitFor({ state: 'hidden' })

      assert.equal(
        await categoryPicker.evaluate((button) => button === document.activeElement),
        true,
      )

      await categoryPicker.click()

      await categoryMenu
        .getByRole('option', { name: '其他', exact: true })
        .click()

      assert.equal(await categoryPicker.innerText(), '其他')

      const importEditor = page.getByRole('textbox', {
        name: '资料内容',
        exact: true,
      })
      const importFooter = createDialog.locator('.knowledge-capture-footer')
      const addAttachment = importFooter.getByRole('button', {
        name: '添加附件',
        exact: true,
      })
      const saveImport = importFooter.getByRole('button', {
        name: '保存资料',
        exact: true,
      })
      const chooser = page.waitForEvent('filechooser')

      await addAttachment.click()

      await (
        await chooser
      ).setFiles({
        name: 'b.png',
        mimeType: 'image/png',
        buffer: Buffer.from('attachment-original'),
      })

      await importFooter.getByText('b.png', { exact: true }).waitFor()

      await importEditor.fill('长正文\n\n'.repeat(100))

      const beforeFooter = await importFooter.boundingBox()

      await importEditor.evaluate((element) => {
        element.closest('.rich-text-body').scrollTop = 600
      })

      const scrolled = await importEditor.evaluate(
        (element) => element.closest('.rich-text-body').scrollTop,
      )
      const afterFooter = await importFooter.boundingBox()
      const saveImportBounds = await saveImport.boundingBox()

      assert.ok(scrolled > 0)

      assert.ok(Math.abs(beforeFooter.y - afterFooter.y) < 1)

      assert.ok(
        saveImportBounds.y >= 0 &&
          saveImportBounds.y + saveImportBounds.height <= 800,
      )

      await page.screenshot({
        path: resolve(tmpdir(), 'coder-source-import-footer-' + width + '.png'),
      })

      await importFooter
        .getByRole('button', { name: '移除附件 b.png', exact: true })
        .click()

      assert.equal(
        await importFooter.getByText('b.png', { exact: true }).count(),
        0,
      )

      await createDialog
        .getByRole('textbox', { name: '资料标题', exact: true })
        .fill('新建资料测试')

      await createDialog
        .getByRole('textbox', { name: '原文链接', exact: true })
        .fill('https://example.org/new-source')

      await importEditor.fill('新建资料的正文')

      await page.evaluate(() => {
        window.failSourceCreate = true
      })

      await saveImport.click()

      await createDialog
        .getByRole('alert')
        .getByText('新建保存失败，请重试')
        .waitFor()

      assert.equal(await importEditor.innerText(), '新建资料的正文')

      await page.evaluate(() => {
        window.failSourceCreate = false
      })

      await saveImport.click()

      await page
        .getByRole('dialog', { name: '新建资料测试', exact: true })
        .waitFor()

      assert.deepEqual(
        await page.evaluate(() => ({
          title: window.createdSource.title,
          url: window.createdSource.url,
          text: window.createdSource.text,
        })),
        {
          title: '新建资料测试',
          url: 'https://example.org/new-source',
          text: '新建资料的正文',
        },
      )

      await page
        .getByRole('button', { name: '关闭新建资料测试', exact: true })
        .click()

      assert.equal(await sourceFilter.innerText(), initialFilter)

      assert.equal(
        await page
          .getByRole('textbox', { name: '搜索资料', exact: true })
          .inputValue(),
        '资料标题示例',
      )

      await toolbar
        .getByRole('button', { name: '新建资料', exact: true })
        .click()

      await cancelImport.click()

      await createDialog.waitFor({ state: 'hidden' })

      assert.equal(
        await page.getByRole('button', { name: '搜索', exact: true }).count(),
        0,
      )

      await page
        .getByRole('textbox', { name: '搜索资料', exact: true })
        .fill('资料标题示例')

      await page
        .getByRole('textbox', { name: '搜索资料', exact: true })
        .press('Enter')

      await page
        .locator('.knowledge-source-title')
        .getByText('资料标题示例', { exact: true })
        .click()
      const detail = page.locator('.knowledge-preview [role="dialog"]')

      assert.equal(await detail.locator('.tiptap h1').count(), 0)

      assert.equal(
        await detail.getByText('正文小节', { exact: true }).count(),
        1,
      )

      await detail
        .getByRole('button', { name: '编辑资料', exact: true })
        .click()

      await checkEditorAppearance(detail)

      const title = detail.getByRole('textbox', {
        name: '资料标题',
        exact: true,
      })
      const url = detail.getByRole('textbox', { name: '原文链接', exact: true })
      const body = detail.getByRole('textbox', {
        name: '资料内容',
        exact: true,
      })
      const titleBox = await title.boundingBox()
      const urlBox = await url.boundingBox()

      assert.ok(Math.abs(titleBox.y - urlBox.y) < 1)

      assert.ok(
        Math.abs(titleBox.width / (titleBox.width + urlBox.width) - 0.66) <
          0.01,
      )

      assert.equal(
        await detail.locator('.source-heading .app-input-underline').count(),
        2,
      )

      assert.equal(await detail.locator('.knowledge-label').count(), 0)

      const editCategory = detail.getByRole('button', {
        name: '选择分类',
        exact: true,
      })
      const editCategoryMenu = detail.getByRole('listbox', {
        name: '选择分类',
        exact: true,
      })

      assert.equal(await editCategory.innerText(), '文档资料')

      await editCategory.click()

      const editMenuBounds = await editCategoryMenu.boundingBox()
      const editDialogBounds = await detail.boundingBox()

      assert.ok(
        editMenuBounds.x >= editDialogBounds.x &&
          editMenuBounds.x + editMenuBounds.width <=
            editDialogBounds.x + editDialogBounds.width,
      )

      assert.ok(
        editMenuBounds.y >= editDialogBounds.y &&
          editMenuBounds.y + editMenuBounds.height <=
            editDialogBounds.y + editDialogBounds.height,
      )

      await editCategoryMenu
        .getByRole('option', { name: '其他', exact: true })
        .click()

      await title.fill('修改后的标题')

      await url.fill('https://example.org/source')

      await body.fill('第一版正文')

      await detail.getByRole('button', { name: '正文', exact: true }).click()

      await body.press('Control+s')

      await page.waitForFunction(() => window.savedSource.text === '第一版正文')

      await detail.locator('.source-save-notice').waitFor()

      assert.equal(await editCategory.innerText(), '其他')

      assert.equal(await page.evaluate(() => window.savedSource.type), 'other')

      assert.equal(await title.inputValue(), '修改后的标题')

      assert.equal(await body.getAttribute('contenteditable'), 'true')

      assert.equal(
        await detail
          .locator('.source-edit-footer .source-save-notice')
          .innerText(),
        '资料已更新',
      )

      assert.equal(
        await detail
          .locator('.knowledge-capture-actions')
          .getByRole('button', { name: '预览', exact: true })
          .count(),
        1,
      )

      await body.evaluate((element) => {
        element.dataset.retained = 'yes'
      })

      await body.fill('第二版正文')

      await title.press('Control+s')

      await page.waitForFunction(() => window.savedSource.text === '第二版正文')

      assert.equal(await body.getAttribute('data-retained'), 'yes')

      assert.equal(
        await page.evaluate(() => window.savedSource.url),
        'https://example.org/source',
      )

      await page.evaluate(() => {
        window.failSourceSave = true
      })

      await editCategory.click()

      await editCategoryMenu
        .getByRole('option', { name: '网盘资料', exact: true })
        .click()

      const attachment = detail
        .locator('.article-attachment-item')
        .filter({ hasText: 'b.png' })
      const removeAttachment = attachment.getByRole('button', {
        name: '移除附件 b.png',
        exact: true,
      })
      const itemBox = await attachment.boundingBox()
      const removeBox = await removeAttachment.boundingBox()

      assert.ok(Math.abs(removeBox.y - itemBox.y) < 1)

      assert.ok(
        Math.abs(removeBox.x + removeBox.width - itemBox.x - itemBox.width) < 1,
      )

      await removeAttachment.click()

      assert.equal(await detail.locator('.article-attachment-item').count(), 1)

      await body.fill('失败后保留的正文')

      await body.press('Control+s')

      await detail.getByRole('alert').getByText('保存失败，请重试').waitFor()

      assert.equal(await body.innerText(), '失败后保留的正文')

      assert.equal(await editCategory.innerText(), '网盘资料')

      assert.equal(await page.evaluate(() => window.savedSource.type), 'other')

      assert.equal(
        await page.evaluate(() => window.savedSource.text),
        '第二版正文',
      )

      await page.evaluate(() => {
        window.failSourceSave = false
      })

      await body.press('Control+s')

      await page.waitForFunction(
        () => window.savedSource.text === '失败后保留的正文',
      )

      await detail.locator('.source-save-notice').waitFor()

      assert.equal(await page.evaluate(() => window.savedSource.type), 'cloud')

      await page.screenshot({
        path: resolve(tmpdir(), 'coder-source-editor-' + width + '.png'),
      })

      await detail.getByRole('button', { name: '预览', exact: true }).click()

      await body.waitFor({ state: 'hidden' })

      await detail
        .locator('.rich-text-preview-body')
        .getByText('失败后保留的正文', { exact: true })
        .waitFor()

      await detail
        .getByRole('button', { name: '继续编辑', exact: true })
        .click()

      await editCategory.click()

      await editCategoryMenu
        .getByRole('option', { name: 'CSDN 或其他公开文章', exact: true })
        .click()

      await detail
        .getByRole('button', { name: '保存修改', exact: true })
        .click()

      await detail
        .getByRole('button', { name: '编辑资料', exact: true })
        .waitFor()

      assert.equal(await page.evaluate(() => window.sourceSaveCalls.length), 5)

      assert.equal(
        await page.evaluate(() => window.savedSource.type),
        'publication',
      )

      await detail
        .getByRole('button', { name: '编辑资料', exact: true })
        .click()

      assert.equal(await editCategory.innerText(), 'CSDN 或其他公开文章')

      await editCategory.click()

      await editCategoryMenu
        .getByRole('option', { name: '文档资料', exact: true })
        .click()

      await detail
        .getByRole('button', { name: '取消编辑', exact: true })
        .click()

      assert.equal(
        await page.evaluate(() => window.savedSource.type),
        'publication',
      )

      await detail
        .getByRole('button', { name: '关闭修改后的标题', exact: true })
        .click()

      assert.equal(await sourceFilter.innerText(), initialFilter)

      assert.equal(
        await page
          .getByRole('textbox', { name: '搜索资料', exact: true })
          .inputValue(),
        '资料标题示例',
      )

      await page
        .getByRole('textbox', { name: '搜索资料', exact: true })
        .fill('')

      await sourceFilter.click()

      await page.getByRole('option', { name: '文档资料', exact: true }).click()

      assert.equal(
        await page
          .locator('.knowledge-source-title')
          .getByText('修改后的标题', { exact: true })
          .count(),
        0,
      )

      await sourceFilter.click()

      await page
        .getByRole('option', { name: 'CSDN 或其他公开文章', exact: true })
        .click()

      await page
        .locator('.knowledge-source-title')
        .getByText('修改后的标题', { exact: true })
        .waitFor()

      assert.deepEqual(
        await page.evaluate(() => window.savedOriginals.map((file) => file.id)),
        ['file-b'],
      )

      assert.equal(
        await page.evaluate(
          () => window.sourceSaveCalls.at(-1).removeOriginalAttachmentIds,
        ),
        undefined,
      )

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test(
  '编辑资料时可粘贴截图，在光标位置预览并提交图片引用',
  { timeout: 90000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const { page, errors } = await openFixturePage(browser, 1024, 'dark')

    await page.evaluate(() =>
      window.showKnowledgeImport({
        id: 'video-source',
        title: '作品笔记',
        type: 'video',
        date: '2026-12-05',
        text: '前后',
        daily: false,
        bytes: 6,
      }),
    )
    const editor = page.getByRole('textbox', { name: '资料内容' })

    await editor.focus()

    await page.keyboard.press('Home')

    await page.keyboard.press('ArrowRight')

    await editor.evaluate((element) => {
      const clipboardData = new DataTransfer()
      const png = atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      )

      clipboardData.items.add(
        new File(
          [Uint8Array.from(png, (byte) => byte.charCodeAt(0))],
          '截图.png',
          { type: 'image/png' },
        ),
      )

      element.dispatchEvent(
        new ClipboardEvent('paste', {
          clipboardData,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    const image = editor.getByRole('img', { name: '截图.png' })

    await image.evaluate((element) => element.decode())

    await editor.press('Control+s')

    assert.equal(
      await page.evaluate(() => window.savedKnowledgeImport.text),
      '前![截图](note-upload:0)后',
    )

    await page.evaluate(() =>
      window.savedKnowledgeImportOptions.onSaved({
        id: 'video-source',
        images: [
          {
            id: 'saved-image.png',
            name: '截图.png',
            mime: 'image/png',
            size: 68,
          },
        ],
      }),
    )

    await page.getByRole('button', { name: '预览', exact: true }).click()

    assert.equal(await editor.getAttribute('contenteditable'), 'false')

    assert.equal(await image.isVisible(), true)

    await page.getByRole('button', { name: '保存修改', exact: true }).click()
    const body = await page.evaluate(() => window.savedKnowledgeImport.text)

    assert.equal(body, '前![截图](./saved-image.png)后')

    assert.deepEqual(
      await page.evaluate(() => window.savedKnowledgeImport.images.keepImages),
      ['saved-image.png'],
    )

    assert.deepEqual(
      await page.evaluate(() => window.savedKnowledgeImport.images.upload()),
      [],
    )

    assert.deepEqual(errors, [])
  },
)

test(
  '公共模型面板在画像入口和富文本弹窗中复用，格式化使用自己的智能体',
  { timeout: 90000 },
  async (context) => {
    const browser = await launchBrowser(context)

    for (const width of [360, 1024]) {
      const { page, errors } = await openFixturePage(browser, width, 'dark')

      if (width === 360) {
        await page.setViewportSize({ width, height: 300 })

        await page.emulateMedia({ reducedMotion: 'reduce' })
      }

      await page.evaluate(
        (longLists) => window.showSharedTaskPickers(longLists),
        width === 360,
      )

      const profile = page.getByRole('button', {
        name: new RegExp('^分析模型 ·'),
      })

      await profile.click()

      const profilePicker = page.getByRole('dialog', { name: '分析模型' })

      await profilePicker
        .getByRole('button', { name: '日常', exact: true })
        .click()

      assert.match(
        await profile.getAttribute('aria-label'),
        new RegExp('本地文本模型.*日常'),
      )

      await page.getByRole('button', { name: '打开资料编辑' }).click()

      const editor = page.getByRole('dialog', { name: '编辑资料' })

      await editor.getByRole('button', { name: 'AI 格式化设置' }).click()

      await page.evaluate(() => {
        document.addEventListener('animationstart', (event) => {
          if (
            event.target.matches(
              '.model-settings-modal[aria-label="格式化模型"]',
            )
          ) {
            event.target.dataset.entered = 'true'
          }
        })
      })

      await editor
        .getByRole('button', { name: new RegExp('^格式化模型 ·') })
        .click()

      const picker = page.getByRole('dialog', { name: '格式化模型' })

      await picker
        .getByRole('button', { name: new RegExp('跟随默认') })
        .waitFor()

      assert.equal(
        await picker
          .getByRole('button', { name: new RegExp('跟随默认') })
          .getAttribute('aria-pressed'),
        'true',
      )

      const bounds = await picker.boundingBox()

      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width)
      const height = await picker.evaluate((element) => element.offsetHeight)

      if (width === 360) {
        assert.ok(height > 0 && height <= 252)

        assert.equal(
          await picker.evaluate(
            (element) => getComputedStyle(element).animationName,
          ),
          'none',
        )

        for (const list of ['.model-list', '.prompt-choice-list']) {
          assert.equal(
            await picker.locator(list).evaluate((element) => {
              element.scrollTop = element.scrollHeight
              const scrolled = element.scrollTop > 0

              element.scrollTop = 0

              return scrolled
            }),
            true,
          )
        }
      } else {
        await picker.and(page.locator('[data-entered="true"]')).waitFor()
      }

      await picker.getByRole('button', { name: '推理模型' }).click()

      const strength = picker.getByRole('slider', { name: '思考强度' }).first()

      await strength.waitFor()

      assert.equal(
        await picker.evaluate((element) => element.offsetHeight),
        height,
      )

      await strength.focus()

      await page.keyboard.press('Home')

      await page.keyboard.press('Escape')

      await picker.waitFor({ state: 'hidden' })

      await editor
        .getByRole('button', { name: new RegExp('^格式化模型 ·') })
        .click()

      await picker.getByRole('button', { name: '日常', exact: true }).click()

      await editor
        .getByRole('button', { name: 'AI 格式化', exact: true })
        .click()

      await editor.getByText('已整理的正文', { exact: true }).waitFor()

      assert.equal(await page.evaluate(() => window.formatModelRequests), 1)

      const selected = await page.evaluate(() => window.formatSelection)

      assert.equal(selected.modelId, 'cli:codex2:reasoner')

      assert.equal(selected.effort, 'low')

      assert.equal(selected.agentId, 'prompt-life')

      assert.match(
        await profile.getAttribute('aria-label'),
        new RegExp('本地文本模型.*日常'),
      )

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test(
  '小R会话进展把运行状态和转圈放在卡片第一行右侧',
  { timeout: 60000 },
  async (context) => {
    const browser = await launchBrowser(context)

    for (const width of [320, 1200]) {
      const { page } = await openFixturePage(browser, width, 'dark')

      await page.addStyleTag({
        path: resolve(mobile, 'src/pages/workspace/omni/omni.css'),
      })

      await page.evaluate(() => window.showOmniProgress())

      const cards = page.locator('.omni-task')
      const header = cards.first().locator('.omni-task-line')

      await header.getByText('小R会话', { exact: true }).waitFor()

      await header.getByText('运行中', { exact: true }).waitFor()

      await header.locator('.loading-orbit').waitFor()

      const { titleBelow, rightGap } = await header.evaluate((line) => {
        const headerBox = line.getBoundingClientRect()
        const titleBox = line.parentElement.querySelector('.omni-task-name').getBoundingClientRect()
        const statusBox = line.querySelector('.omni-task-status').getBoundingClientRect()

        return {
          titleBelow: titleBox.top >= headerBox.bottom,
          rightGap: Math.abs(headerBox.right - statusBox.right),
        }
      })

      assert.ok(titleBelow)

      assert.ok(rightGap <= 1, '第一行状态离右边缘 ' + rightGap + 'px')

      assert.equal(
        await cards.last().locator('.omni-task-line .omni-task-name').innerText(),
        '项目目录',
      )

      await page.close()
    }
  },
)

test(
  '混排图片和打开后的预览都能右键复制原图',
  { timeout: 90000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const origin = 'http://127.0.0.1:9006'
    const { page, errors } = await openFixturePage(browser, 1024, 'dark', false, origin)

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
    const image = await sharp({
      create: { width: 36, height: 24, channels: 3, background: '#36a796' },
    })
      .png()
      .toBuffer()

    await page.evaluate(
      (source) => {
        window.uni.createSelectorQuery = () => {
          const query = {
            in: () => query,
            select: () => query,
            boundingClientRect: () => query,
            exec: (callback) => callback([{ width: 600, height: 400 }]),
          }

          return query
        }

        window.showFileImagePreview(source)
      },
      'data:image/png;base64,' + image.toString('base64'),
    )

    /** Copy from the right-click menu and verify the browser's actual clipboard.
     * @param target Image in the active view.
     */
    async function copyOriginal(target) {
      await page.evaluate(() => navigator.clipboard.writeText('未复制图片'))

      await target.click({ button: 'right' })

      await page.getByRole('button', { name: '复制图片', exact: true }).click()

      const deadline = Date.now() + 5000

      while (Date.now() < deadline) {
        const picture = await page.evaluate(async () => {
          const [item] = await navigator.clipboard.read()

          if (!item?.types.includes('image/png')) {
            return
          }

          const image = await createImageBitmap(await item.getType('image/png'))
          const size = [image.width, image.height]
          const canvas = new OffscreenCanvas(image.width, image.height)
          const context = canvas.getContext('2d')

          context.drawImage(image, 0, 0)

          image.close()

          return { size, color: Array.from(context.getImageData(0, 0, 1, 1).data) }
        })

        if (picture) {
          assert.deepEqual(picture, { size: [36, 24], color: [54, 167, 150, 255] })

          return
        }

        await new Promise((resolve) => setTimeout(resolve, 50))
      }

      assert.fail('剪贴板中没有原图')
    }

    const filePreview = page.locator('img.webpage-image')

    await filePreview.evaluate((image) => image.decode())

    await copyOriginal(filePreview)

    assert.ok(await filePreview.isVisible())

    await page.locator('.webpage-backdrop').click({ position: { x: 2, y: 2 } })

    await filePreview.waitFor({ state: 'hidden' })

    await page.evaluate(() => {
      const input = document.createElement('textarea')

      input.addEventListener('paste', (event) => {
        input.value = event.clipboardData?.files[0]?.type || ''

        event.preventDefault()
      })

      document.body.append(input)

      input.focus()
    })

    await page.keyboard.press('Control+V')

    assert.equal(await page.locator('body > textarea').inputValue(), 'image/png')

    await page.locator('body > textarea').evaluate((input) => input.remove())

    await page.evaluate(
      (picture) =>
        window.showMixedAnswer(
          '\x60\x60\x60coder-mixed-v1\n{"type":"image","assetId":"first","alt":"图","caption":"生成结果"}\n\x60\x60\x60',
          [{ id: 'first', kind: 'image' }],
          picture,
        ),
      'data:image/png;base64,' + image.toString('base64'),
    )
    const photo = page.getByRole('button', { name: '查看原图：图' })

    await copyOriginal(photo)

    await photo.click()

    await copyOriginal(page.locator('.attachment-full-image'))

    assert.deepEqual(errors, [])
  },
)

test(
  'AI 格式化预览并保存参考图变体和文档配图',
  { timeout: 90000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const png = await sharp({
      create: { width: 24, height: 16, channels: 3, background: '#b95536' },
    })
      .png()
      .toBuffer()

    for (const withReference of [true, false]) {
      const { page, errors } = await openFixturePage(
        browser,
        withReference ? 1024 : 390,
        'dark',
      )
      const data = png.toString('base64')

      await page.evaluate(
        ([reference, bytes, size]) =>
          window.showImageFormatting(reference, bytes, size),
        [withReference, data, png.length],
      )
      const editor = page.getByRole('textbox', { name: '条目正文' })

      if (withReference) {
        await editor.locator('.rich-text-image img[src]').click()
      }

      await page.getByRole('button', { name: 'AI 格式化设置' }).click()

      await page
        .getByRole('textbox', { name: '格式化特殊要求' })
        .fill(
          withReference ? '参考这张图生成两张相似的新图' : '给这篇文档配两张图',
        )

      await page.getByRole('button', { name: 'AI 格式化', exact: true }).click()

      const task = page.getByRole('button', { name: '查看小R任务' })

      await task.click()

      assert.equal(
        await page.evaluate(() => window.openedImageTask),
        'image-session',
      )

      await page.evaluate(() => window.finishFixtureImageTask())
      const preview = page.getByRole('group', { name: '格式化预览' })

      await preview.waitFor()
      const expected = withReference ? 3 : 2
      const pictures = page.locator('.rich-text-preview img')

      await pictures.last().waitFor()

      assert.equal(await pictures.count(), expected)

      const request = await page.evaluate(() => window.imageFormatRequest)

      assert.equal(request.imageEditing, true)

      assert.equal(
        request.requirements,
        withReference ? '参考这张图生成两张相似的新图' : '给这篇文档配两张图',
      )

      assert.equal(
        request.html.includes('data-note-selected="1"'),
        withReference,
      )

      assert.equal(request.html.includes(data), false)

      assert.deepEqual(await page.evaluate(() => window.imageRequests), [
        {
          prompt: '根据正文画出示意图',
          count: 2,
          model: 'format',
          target: { kind: 'note', id: 'fixture-note' },
          ...(withReference && { reference: data }),
        },
      ])

      if (withReference) {
        await preview.getByRole('button', { name: '取消预览' }).click()

        assert.match(await editor.innerText(), new RegExp('待整理正文'))

        assert.equal(await editor.locator('.rich-text-image img').count(), 1)

        await page
          .getByRole('button', { name: 'AI 格式化', exact: true })
          .click()

        await task.waitFor()

        await page.evaluate(() => window.finishFixtureImageTask())
      }

      await preview.getByRole('button', { name: '应用到正文' }).click()

      await editor.getByRole('heading', { name: '排版后的介绍' }).waitFor()

      assert.equal(
        await editor.locator('.rich-text-image img').count(),
        expected,
      )

      await page.getByRole('button', { name: '保存测试笔记' }).click()

      await page.waitForFunction(() => window.formattedNote)
      const saved = await page.evaluate(() => window.formattedNote)

      assert.equal(saved.files.length, 0)

      assert.equal(saved.keepImages.length, expected)

      for (const id of saved.keepImages) {
        assert.ok(saved.markdown.includes('./' + id))
      }

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test(
  '新建笔记和资料的格式化设置随内容显示主题色，格式化按钮跟随特效',
  { timeout: 90000 },
  async (context) => {
    const browser = await launchBrowser(context)

    for (const [kind, title, theme, width] of [
      ['notes', '新增条目', 'dark', 1024],
      ['sources', '新建资料', 'light', 390],
    ]) {
      const { page, errors } = await openFixturePage(browser, width, theme)

      await page.addStyleTag({
        path: resolve(mobile, 'src/styles/liquid-glass.css'),
      })

      await page.evaluate((kind) => window.showSourceLibrary(kind), kind)
      const create = page.getByRole('button', { name: title, exact: true })
      const dialog = page.getByRole('dialog', { name: title, exact: true })
      const settings = dialog.getByRole('button', { name: 'AI 格式化设置' })
      const requirements = dialog.getByRole('textbox', { name: '格式化特殊要求' })
      const format = dialog.getByRole('button', {
        name: 'AI 格式化',
        exact: true,
      })
      const iconColor = () =>
        settings.locator('.rich-text-settings-icon').evaluate(
          (icon) => getComputedStyle(icon).backgroundColor,
        )
      const background = () =>
        settings.evaluate((button) => getComputedStyle(button).backgroundColor)

      await create.click()

      const initial = await iconColor()
      const accent = await settings.evaluate((button) => {
        const probe = document.createElement('span')

        probe.style.color = 'var(--control-accent)'

        button.append(probe)

        const color = getComputedStyle(probe).color

        probe.remove()

        return color
      })

      await settings.click()

      assert.equal(await requirements.inputValue(), '')

      await requirements.fill('   ')

      assert.equal(await iconColor(), initial)

      await requirements.fill('按主题整理')

      assert.equal(await iconColor(), accent)

      assert.equal(await background(), 'rgba(0, 0, 0, 0)')

      await settings.click()

      await requirements.waitFor({ state: 'hidden' })

      assert.equal(await iconColor(), accent)

      assert.equal(await background(), 'rgba(0, 0, 0, 0)')

      let glassTexture

      for (const [classes, filter] of [
        [[], 'none'],
        [['omni-effects'], 'blur(8px) saturate(1.5)'],
        [['omni-effects', 'omni-effects-glass'], 'blur(16px) saturate(1.8)'],
        [
          ['omni-effects', 'omni-effects-glass', 'omni-effects-crystal'],
          'blur(16px) saturate(1.8)',
        ],
      ]) {
        await page.evaluate((effects) => {
          document.documentElement.className = [
            `theme-${document.documentElement.dataset.theme}`,
            'workspace',
            'omni-active',
            ...effects,
          ].join(' ')
        }, classes)

        assert.equal(await format.isDisabled(), true)

        const { backdropFilter, backgroundImage, borderRadius } =
          await format.evaluate((button) => {
            const style = getComputedStyle(button)

            return {
              backdropFilter: style.backdropFilter,
              backgroundImage: style.backgroundImage,
              borderRadius: style.borderRadius,
            }
          })

        assert.equal(backdropFilter, filter)

        assert.equal(borderRadius, '6px')

        assert.equal(backgroundImage === 'none', classes.length === 0, classes.join(' '))

        assert.equal(await background(), 'rgba(0, 0, 0, 0)')

        assert.equal(await iconColor(), accent)

        if (classes.length === 2) {glassTexture = backgroundImage}

        if (classes.length === 3) {assert.notEqual(backgroundImage, glassTexture)}
      }

      await dialog.locator('.tiptap').fill('待格式化的正文')

      assert.equal(await format.isEnabled(), true)

      assert.notEqual(
        await format.evaluate((button) => getComputedStyle(button).backgroundImage),
        'none',
      )

      await settings.click()

      assert.equal(await requirements.inputValue(), '按主题整理')

      await requirements.fill('')

      assert.equal(await iconColor(), initial)

      await requirements.fill('只用于这份内容')

      await dialog.getByRole('button', { name: '关闭' + title, exact: true }).click()

      await dialog.waitFor({ state: 'hidden' })

      await create.click()

      assert.equal(await iconColor(), initial)

      await settings.click()

      assert.equal(await requirements.inputValue(), '')

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test('重新打开生图中的笔记，完成后图片可并排预览', { timeout: 90000 }, async (context) => {
  const browser = await launchBrowser(context)
  const { page, errors } = await openFixturePage(browser, 900, 'dark')
  const png = await sharp({
    create: { width: 420, height: 280, channels: 3, background: '#48464c' },
  }).png().toBuffer()

  await page.evaluate(([data, size]) => window.showImageFormatting(false, data, size), [png.toString('base64'), png.length])

  const format = page.getByRole('button', { name: 'AI 格式化', exact: true })
  const busy = page.getByRole('button', { name: '小R 正在处理生图任务…' })
  const task = page.getByRole('button', { name: '查看小R任务' })
  const editor = page.getByRole('textbox', { name: '条目正文' })

  await page.getByRole('button', { name: 'AI 格式化设置' }).click()

  await page.getByRole('textbox', { name: '格式化特殊要求' }).fill('给这篇笔记配两张图')

  await format.click()

  await task.waitFor()

  await page.evaluate(() => window.openFixtureImageEditor(null))

  await editor.waitFor({ state: 'detached' })

  await page.evaluate(() => window.openFixtureImageEditor('other-note'))

  await format.waitFor()

  assert.equal(await format.isEnabled(), true)

  await page.evaluate(() => window.openFixtureImageEditor('fixture-note'))

  await busy.waitFor()

  assert.equal(await busy.isDisabled(), true)

  await task.click()

  assert.equal(await page.evaluate(() => window.openedImageTask), 'image-session')

  assert.equal(await page.evaluate(() => window.imageRequests.length), 1)

  await page.evaluate(() => window.finishFixtureImageTask())

  await format.waitFor()

  assert.equal(await format.isEnabled(), true)

  await page.evaluate(() => window.openFixtureImageEditor(null))

  await editor.waitFor({ state: 'detached' })

  await page.evaluate(() => window.openFixtureImageEditor('fixture-note'))

  const editableImages = editor.locator('.rich-text-image img[src]')

  await editableImages.nth(1).waitFor()
  const first = await editableImages.nth(0).boundingBox()
  const second = await editableImages.nth(1).boundingBox()

  assert.equal(first.y, second.y)

  assert.ok(second.x >= first.x + first.width)

  await page.getByRole('button', { name: '切换测试预览' }).click()
  const previewImages = page.locator('.rich-text-preview img')

  await previewImages.nth(1).waitFor()
  const firstPreview = await previewImages.nth(0).boundingBox()
  const secondPreview = await previewImages.nth(1).boundingBox()

  assert.equal(firstPreview.y, secondPreview.y)

  assert.ok(secondPreview.x >= firstPreview.x + firstPreview.width)

  await page.setViewportSize({ width: 390, height: 800 })

  assert.ok((await previewImages.nth(1).boundingBox()).y > (await previewImages.nth(0).boundingBox()).y)

  await page.getByRole('button', { name: '切换测试预览' }).click()

  assert.ok((await editableImages.nth(1).boundingBox()).y > (await editableImages.nth(0).boundingBox()).y)

  assert.deepEqual(errors, [])
})

test(
  '富文本齿轮重开时复用目录，请求失败及切换电脑后可以重新读取',
  { timeout: 90000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const { page, errors } = await openFixturePage(browser, 1024, 'dark')

    await page.evaluate(() => {
      window.showSharedTaskPickers(false)

      window.setFixtureEditorConnection('connected')

      window.readFixtureFormatModels = () =>
        new Promise((resolve, reject) => {
          window.resolveFixtureModels = resolve

          window.rejectFixtureModels = reject
        })
    })
    const openEditor = page.getByRole('button', { name: '打开资料编辑' })

    await openEditor.click()

    const editor = page.getByRole('dialog', { name: '编辑资料' })
    const settings = editor.getByRole('button', { name: 'AI 格式化设置' })
    const reading = editor.getByText('正在读取模型…', { exact: true })

    await settings.click()

    await reading.waitFor()

    await settings.click()

    await settings.click()

    assert.equal(await page.evaluate(() => window.formatModelRequests), 1)

    await page.evaluate(() => window.rejectFixtureModels(new Error('连接失败')))

    await editor.getByText('无法读取文本模型，请检查连接后重试').waitFor()

    await settings.click()

    await settings.click()

    await page.evaluate(() =>
      window.resolveFixtureModels([{ id: 'pc-a', label: '电脑 A 模型' }]),
    )
    const picker = editor
      .getByRole('button', { name: new RegExp('格式化模型') })
      .filter({ hasText: '电脑 A 模型' })

    await picker.waitFor()

    await settings.click()

    await settings.click()

    await picker.waitFor()

    assert.equal(await page.evaluate(() => window.formatModelRequests), 2)

    await page.clock.setFixedTime(new Date(Date.now() + 6 * 60 * 1000))

    await settings.click()

    await settings.click()

    await reading.waitFor()

    await page.evaluate(() => {
      window.resolvePreviousFixtureModels = window.resolveFixtureModels

      window.setFixtureEditorConnection('disconnected')

      window.setFixtureEditorConnection('connected')
    })

    await picker.waitFor({ state: 'hidden' })

    await settings.click()

    await settings.click()

    await reading.waitFor()

    await page.evaluate(() =>
      window.resolveFixtureModels([{ id: 'pc-b', label: '电脑 B 模型' }]),
    )

    await page.evaluate(() =>
      window.resolvePreviousFixtureModels([
        { id: 'pc-a', label: '电脑 A 模型' },
      ]),
    )

    await editor
      .getByRole('button', { name: new RegExp('格式化模型') })
      .filter({ hasText: '电脑 B 模型' })
      .waitFor()

    assert.equal(await page.evaluate(() => window.formatModelRequests), 4)

    assert.deepEqual(errors, [])
  },
)

test(
  '技能设置支持搜索、查看 Markdown、富文本保存和确认删除',
  { timeout: 90000 },
  async (context) => {
    const { tsImport } = await import('tsx/esm/api')
    const { SkillManagement } = await tsImport(
      '../../apps/pc-agent/src/services/SkillManagement.ts',
      import.meta.url,
    )
    const folder = await mkdtemp(resolve(tmpdir(), 'coder-settings-ui-'))

    context.after(() => rm(folder, { recursive: true, force: true }))
    const shared = resolve(folder, 'shared/skills')
    const desktop = resolve(folder, 'codex/skills')
    const system = resolve(desktop, '.system/skill-creator/SKILL.md')

    await mkdir(dirname(system), { recursive: true })

    await writeFile(
      system,
      '---\nname: skill-creator\ndescription: 创建并验证可复用的技能。\n---\n\n## 使用说明\n\n填写技能用途和步骤。\n',
    )
    const service = new SkillManagement(shared, desktop, async () => ({
      data: [
        {
          errors: [],
          skills: [
            {
              name: 'skill-creator',
              description: '创建并验证可复用的技能。',
              path: system,
            },
          ],
        },
      ],
    }))
    const body =
      '## 使用场景\n\n为团队整理每周工作进展，生成可直接分享的周报。\n\n## 操作步骤\n\n1. 汇总本周完成的事项和相关变更。\n2. 标出待解决的问题与负责人。\n3. 按已完成、进行中和下周计划输出周报。\n'
    const report = service.save({
      name: 'weekly-report',
      description: '汇总工作进展、阻塞项和下周计划。',
      body,
    })

    service.save({
      name: 'release-check',
      description: '检查版本变更、发布说明和回归结果。',
      body: '## 发布检查\n\n核对版本与回归结果。',
    })

    service.save({
      name: 'meeting-notes',
      description: '从会议记录提取决定、负责人和截止日期。',
      body: '## 会议纪要\n\n记录决定和待办事项。',
    })

    await mkdir(resolve(desktop, 'frontend-code-zip'))

    await writeFile(
      resolve(desktop, 'frontend-code-zip/SKILL.md'),
      '---\nname: frontend-code-zip\ndescription: 按原目录结构打包前端源码和工程配置。\n---\n\n排除依赖、缓存和构建产物。\n',
    )

    const browser = await launchBrowser(context)
    const { page, errors } = await openFixturePage(browser, 1150, 'dark')

    await page.exposeFunction('skillRequest', (action, payload) => {
      const handlers = {
        'settings.skills': () => service.list(),
        'settings.skillRead': () => service.read(payload.id),
        'settings.skillSave': () => service.save(payload),
        'settings.skillDelete': () => service.delete(payload),
      }

      return handlers[action]()
    })

    await page.evaluate(() => {
      document.documentElement.style.setProperty('--control-accent', '#f2b95e')

      window.connectSettings()
    })

    await page.getByRole('button', { name: '打开设置' }).click()

    await page.getByRole('button', { name: '技能', exact: true }).click()
    const row = page.locator('.skill-row').filter({ hasText: 'weekly-report' })

    await row.waitFor()

    assert.equal(
      await row
        .locator('.skill-actions')
        .evaluate((element) => getComputedStyle(element).opacity),
      '0',
    )

    await row.hover()
    const edit = page.getByRole('button', { name: '编辑 weekly-report' })
    const remove = page.getByRole('button', { name: '删除 weekly-report' })

    assert.equal(
      await edit.locator('img').getAttribute('src'),
      '/static/icons/edit.svg',
    )

    assert.equal(
      await remove.locator('img').getAttribute('src'),
      '/static/icons/trash.svg',
    )

    assert.equal(
      await remove.evaluate((element) => getComputedStyle(element).opacity),
      '0.54',
    )

    assert.equal(
      await page.getByRole('button', { name: '编辑 skill-creator' }).count(),
      0,
    )
    const previewDir = process.env.CODER_SKILLS_PREVIEW_DIR

    if (previewDir) {
      await mkdir(previewDir, { recursive: true })

      await page.getByRole('dialog', { name: '设置' }).screenshot({
        path: resolve(previewDir, 'skill-settings.png'),
        animations: 'disabled',
      })
    }

    await row
      .getByRole('button', { name: 'weekly-report', exact: true })
      .click()
    const detail = page.getByRole('dialog', { name: 'weekly-report' })

    await detail
      .getByText('使用场景')
      .waitFor()
      .catch(async (error) => {
        assert.fail(
          String(error) +
            '\n' +
            JSON.stringify({
              dialogs: await page.locator('[role="dialog"]').allTextContents(),
              errors,
            }),
        )
      })

    assert.ok((await detail.boundingBox()).width >= 800)

    if (previewDir) {
      await detail.screenshot({
        path: resolve(previewDir, 'skill-preview.png'),
        animations: 'disabled',
      })
    }

    await detail.getByRole('button', { name: 'Markdown 源文' }).click()

    assert.match(
      await detail.locator('.skill-source-text').innerText(),
      new RegExp('name: weekly-report'),
    )

    await page.keyboard.press('Escape')

    await detail.waitFor({ state: 'hidden' })

    await page.getByRole('dialog', { name: '设置' }).waitFor()

    const search = page.getByRole('textbox', { name: '搜索技能' })

    await search.fill('下周计划')

    assert.equal(await page.locator('.skill-row').count(), 1)

    await search.fill('')

    await edit.focus()

    await edit.click()
    const editor = page.getByRole('dialog', { name: '编辑技能' })
    const content = editor.getByRole('textbox', { name: '技能正文' })

    await content.waitFor()

    if (previewDir) {
      await editor.screenshot({
        path: resolve(previewDir, 'skill-editor.png'),
        animations: 'disabled',
      })
    }

    await content.press('Control+End')

    await content.press('Enter')

    await page.keyboard.insertText('检查排期与负责人。')

    await editor.getByRole('button', { name: '保存', exact: true }).click()

    await editor.waitFor({ state: 'hidden' })

    assert.match(service.read(report.id).body, new RegExp('检查排期与负责人。'))

    await page.getByRole('button', { name: '新增技能' }).click()
    const create = page.getByRole('dialog', { name: '新增技能' })

    await create.getByRole('textbox', { name: '技能名称' }).fill('checklist')

    await create.getByRole('textbox', { name: '技能说明' }).fill('检查事项')

    await create
      .getByRole('textbox', { name: '技能正文' })
      .fill('逐项检查并记录结果。')

    await create.getByRole('button', { name: '保存', exact: true }).click()

    await page.getByRole('button', { name: 'checklist', exact: true }).waitFor()

    await remove.focus()

    await remove.click()
    const confirmation = page.getByRole('dialog', { name: '删除技能' })

    await confirmation.getByRole('button', { name: '取消' }).click()

    assert.ok(service.read(report.id))

    await remove.click()

    await confirmation
      .getByRole('button', { name: '删除', exact: true })
      .click()

    await row.waitFor({ state: 'detached' })

    assert.throws(() => service.read(report.id), new RegExp('技能不存在'))

    assert.deepEqual(errors, [])
  },
)

test(
  '主题颜色等宽排列，窄屏两列，键盘可切换选中标记',
  { timeout: 45000 },
  async (context) => {
    const browser = await launchBrowser(context)

    for (const [width, theme, columns] of [
      [1366, 'dark', 4],
      [320, 'light', 2],
    ]) {
      const { page, errors } = await openFixturePage(browser, width, theme)

      await page.addStyleTag({
        content:
          '.settings-dialog{--app-form-dialog-width:820px;--app-form-dialog-height:680px;--app-form-dialog-body-flex:1;--app-form-dialog-body-padding:0}',
      })

      await page.getByRole('button', { name: '打开设置' }).click()

      const palette = page.getByRole('group', { name: '主题颜色' })
      const blue = palette.getByRole('button', { name: '默认蓝' })
      const red = palette.getByRole('button', { name: '柔和红' })
      const slate = palette.getByRole('button', { name: '雾蓝灰' })
      const options = palette.getByRole('button')

      await blue.waitFor()

      assert.deepEqual(await options.allTextContents(), [
        '默认蓝',
        '青绿',
        '紫色',
        '琥珀',
        '珊瑚橙',
        '柔和红',
        '橄榄绿',
        '雾蓝灰',
      ])

      await palette.evaluate(async (element) => {
        const animations = element.closest('.dialog-surface').getAnimations()

        await Promise.allSettled(
          animations.map((animation) => animation.finished),
        )
      })

      const boxes = await options.evaluateAll((buttons) =>
        buttons.map((button) => {
          const { top, left, right, width, height } =
            button.getBoundingClientRect()

          return { top, left, right, width, height }
        }),
      )
      const bounds = await palette.boundingBox()

      assert.ok(bounds)

      const rows = Map.groupBy(boxes, ({ top }) => Math.round(top))

      assert.equal(rows.size, boxes.length / columns)

      for (const row of rows.values()) {
        assert.equal(row.length, columns)
      }

      for (const box of boxes) {
        assert.ok(Math.abs(box.width - boxes[0].width) < 1)

        assert.ok(
          box.height >= 44 && Math.abs(box.height - boxes[0].height) < 1,
        )

        assert.ok(
          box.left >= bounds.x - 1 && box.right <= bounds.x + bounds.width + 1,
        )
      }

      assert.equal(await blue.getAttribute('aria-pressed'), 'true')

      await red.press('Space')

      await red.locator('.theme-color-check').waitFor()

      assert.equal(await red.getAttribute('aria-pressed'), 'true')

      await slate.press('Space')

      assert.equal(await slate.getAttribute('aria-pressed'), 'true')

      assert.equal(await blue.getAttribute('aria-pressed'), 'false')

      assert.equal(await palette.locator('.theme-color-check').count(), 1)

      await slate.locator('.theme-color-check').waitFor()

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test(
  '桌宠分段控件使用圆角滑块，悬停无底色',
  { timeout: 45000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const { page } = await openFixturePage(browser, 1280, 'dark')

    await page.evaluate(() => window.openDesktopPetSettingsFixture())

    for (const [label, option] of [
      ['宠物大小', '150%'],
      ['窗口层级', '普通'],
      ['颜色应用范围', '眼睛'],
    ]) {
      const control = page.getByRole('group', { name: label, exact: true })
      const indicator = control.locator('.segment-indicator')
      const button = control.getByRole('button', { name: option, exact: true })

      await indicator.waitFor()

      assert.equal(await indicator.count(), 1)

      for (const part of [control, indicator]) {
        const rounded = await part.evaluate((element) => {
          const style = getComputedStyle(element)

          return (
            style.borderRadius ===
            style.getPropertyValue('--radius-pill').trim()
          )
        })

        assert.ok(rounded, label)
      }

      await button.hover()

      assert.equal(
        await button.evaluate(
          (element) => getComputedStyle(element).backgroundColor,
        ),
        'rgba(0, 0, 0, 0)',
      )

      const before = await indicator.boundingBox()

      await button.click()

      await control
        .getByRole('button', { name: option, exact: true, pressed: true })
        .waitFor()

      const target = await button.boundingBox()

      assert.ok(Math.abs(target.x - before.x) > 1, label)

      await page.waitForFunction(
        ({ label, target }) => {
          const control = [
            ...document.querySelectorAll('.app-segmented-control'),
          ].find((element) => element.getAttribute('aria-label') === label)
          const rect = control
            ?.querySelector('.segment-indicator')
            ?.getBoundingClientRect()

          return (
            rect &&
            Math.abs(rect.x - target.x) < 1 &&
            Math.abs(rect.width - target.width) < 1
          )
        },
        { label, target },
      )
    }
  },
)

test(
  '桌宠设置默认渲染 3D，宽屏并排配置和预览，窄屏换行',
  { timeout: 45000 },
  async (context) => {
    const browser = await launchBrowser(context)

    for (const width of [1280, 375]) {
      const { page, errors } = await openFixturePage(browser, width, 'dark')

      if (width === 1280) {
        await page.clock.install()
      }

      await page.evaluate(() => window.openDesktopPetSettingsFixture())

      const controls = page.locator('.pet-controls')
      const canvas = page.locator('.three-canvas')
      const toggles = page.locator('.pet-toggle')

      try {
        await canvas.waitFor({ state: 'visible' })

        await page.waitForFunction(() => {
          const surface = document.querySelector('canvas.three-canvas')

          return (
            surface?.hasAttribute('width') && !!surface.getContext('webgl2')
          )
        })
      } catch (cause) {
        throw new Error(
          JSON.stringify({
            width,
            errors,
            stage: await page.evaluate(
              () => document.querySelector('.pet-stage')?.outerHTML,
            ),
          }),
          { cause },
        )
      }

      const [left, preview, first, last] = await Promise.all([
        controls.boundingBox(),
        canvas.boundingBox(),
        toggles.first().boundingBox(),
        toggles.last().boundingBox(),
      ])

      assert.equal(await toggles.count(), 4)

      assert.equal(await page.getByText('试播', { exact: true }).count(), 0)

      assert.ok(
        await page
          .getByRole('button', { name: '桌面宠物', exact: true })
          .locator('img[src="/static/icons/desktop-pet.svg"]')
          .evaluate(async (icon) => {
            await icon.decode()

            return icon.naturalWidth > 0
          }),
      )

      if (width === 1280) {
        assert.equal(first.y, last.y)

        assert.ok(preview.x >= left.x + left.width)

        const surface = page.locator('.three-surface')
        const pose = page.locator('.three-pose')
        /** Measure the rendered pet pixels above the solid preview background. */
        const petHeight = async () => {
          const { data, info } = await sharp(await canvas.screenshot())
            .removeAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true })
          const background = data.subarray(0, 3)
          let top = info.height
          let bottom = -1

          for (let y = 0; y < info.height; y++) {
            for (let x = 0; x < info.width; x++) {
              const index = (y * info.width + x) * info.channels

              if (
                background.some(
                  (channel, i) => Math.abs(channel - data[index + i]) > 35,
                )
              ) {
                top = Math.min(top, y)

                bottom = y
                break
              }
            }
          }

          return bottom - top + 1
        }

        for (const label of [
          '待机',
          '工作中',
          '等待输入',
          '已完成',
          '任务失败',
          '内存快满了',
          '休息中',
          '游泳',
          '生气了',
          '离线',
          '待机',
        ]) {
          assert.equal(await pose.textContent(), label)

          await page.clock.fastForward(3000)
        }

        const originalHeight = await petHeight()

        await page.getByRole('button', { name: '150%', exact: true }).click()

        await page.clock.fastForward(64)

        assert.equal(
          await page
            .getByRole('button', { name: '150%', exact: true })
            .getAttribute('aria-pressed'),
          'true',
        )

        const enlargedHeight = await petHeight()

        assert.ok(
          enlargedHeight >= originalHeight * 1.4,
          `${originalHeight} → ${enlargedHeight}`,
        )

        await page
          .locator('.pet-slider')
          .evaluate((slider) =>
            slider.dispatchEvent(
              new CustomEvent('changing', { detail: { value: 55 } }),
            ),
          )

        assert.equal(
          await surface.evaluate(
            (element) => getComputedStyle(element).opacity,
          ),
          '0.55',
        )
      } else {
        assert.ok(last.y > first.y)

        assert.ok(left.y >= preview.y + preview.height)

        assert.ok(preview.x >= 0 && preview.x + preview.width <= width)
      }

      const glow = page.getByRole('switch', { name: '光效', exact: true })

      assert.equal(await glow.getAttribute('aria-checked'), 'true')

      await glow.click()

      await page.waitForFunction(
        () =>
          document
            .querySelector('[role="switch"][aria-label="光效"]')
            ?.getAttribute('aria-checked') === 'false',
      )

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test(
  '桌宠形象下拉在设置弹窗内紧贴按钮展开',
  { timeout: 45000 },
  async (context) => {
    const browser = await launchBrowser(context)

    for (const [width, height] of [
      [1366, 732],
      [375, 650],
    ]) {
      const { page } = await openFixturePage(browser, width, 'dark')

      await page.setViewportSize({ width, height })

      await page.addStyleTag({
        content:
          '.settings-dialog{--app-form-dialog-width:820px;--app-form-dialog-height:680px;--app-form-dialog-body-flex:1;--app-form-dialog-body-padding:0}',
      })

      await page.evaluate(() => window.openDesktopPetSettingsFixture())

      const selector = page.getByRole('button', { name: '切换桌宠形象' })

      await selector.click()

      const listbox = page.getByRole('listbox', { name: '切换桌宠形象' })

      await listbox.waitFor({ state: 'visible' })

      await listbox.evaluate(async (menu) => {
        const animations = menu.closest('.dialog-surface').getAnimations()

        await Promise.allSettled(
          animations.map((animation) => animation.finished),
        )
      })

      const [trigger, menu, bounds] = await Promise.all([
        selector.boundingBox(),
        listbox.boundingBox(),
        page.locator('.settings-scroll').boundingBox(),
      ])

      assert.ok(trigger && menu && bounds)
      const gap = menu.y - (trigger.y + trigger.height)

      assert.ok(Math.abs(gap - 8) <= 1, `viewport ${width}: gap ${gap}px`)

      assert.ok(
        Math.abs(menu.x + menu.width - (trigger.x + trigger.width)) <= 1,
        `viewport ${width}: menu must align with the trigger's right edge`,
      )

      assert.ok(
        menu.x >= bounds.x && menu.x + menu.width <= bounds.x + bounds.width,
      )

      assert.ok(
        menu.y >= bounds.y && menu.y + menu.height <= bounds.y + bounds.height,
      )

      await listbox.getByRole('option', { name: '小码（默认）' }).click()

      await listbox.waitFor({ state: 'hidden' })

      await page.close()
    }
  },
)

test(
  '桌宠 ZIP 可上传、换回默认、删除，样例确认保存到电脑桌面',
  { timeout: 45000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const { page, errors } = await openFixturePage(browser, 1280, 'dark')

    await page.evaluate(() => window.openDesktopPetSettingsFixture())

    const upload = page.getByRole('button', { name: '上传 ZIP', exact: true })
    const selector = page.getByRole('button', { name: '切换桌宠形象' })
    const colors = page.locator('.pet-color')

    for (const name of ['装甲柴犬', '装甲狸猫']) {
      const chooser = page.waitForEvent('filechooser')

      await upload.click()

      await (
        await chooser
      ).setFiles({
        name: name + '.zip',
        mimeType: 'application/zip',
        buffer: Buffer.from('sprite test'),
      })

      await selector.getByText(name, { exact: true }).waitFor()

      await colors.waitFor({ state: 'detached' })
    }

    await selector.click()

    await page.getByRole('option', { name: '小码（默认）' }).click()

    await colors.waitFor()

    await selector.click()

    await page.getByRole('option', { name: '装甲柴犬' }).click()

    await colors.waitFor({ state: 'detached' })

    await page.getByRole('button', { name: '删除', exact: true }).click()

    await page
      .getByRole('dialog', { name: '删除桌宠形象' })
      .getByRole('button', { name: '删除', exact: true })
      .click()

    await colors.waitFor()

    await selector.click()

    assert.equal(
      await page.getByRole('option', { name: '装甲柴犬' }).count(),
      0,
    )

    await page.getByRole('option', { name: '装甲狸猫' }).click()

    await colors.waitFor({ state: 'detached' })

    await page.getByRole('button', { name: '下载样例' }).click()

    await page.getByText('已保存到电脑桌面 · 小码.zip').waitFor()

    assert.deepEqual(errors, [])
  },
)

test(
  'H5 功能设置移除屏幕遮罩并保留自启动和资源监控',
  { timeout: 45000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const { page, errors } = await openFixturePage(browser, 390, 'dark')

    await page.getByRole('button', { name: '打开设置' }).click()
    const settings = page.getByRole('dialog', { name: '设置', exact: true })

    await settings.getByRole('button', { name: '功能', exact: true }).click()

    await settings.getByRole('switch', { name: '开机自启动' }).waitFor()

    await settings.getByRole('switch', { name: '资源监控' }).waitFor()

    assert.equal(
      await settings.getByText('屏幕遮罩', { exact: true }).count(),
      0,
    )

    assert.deepEqual(errors, [])
  },
)

test(
  'H5 更新按钮显示下载百分比，Docker 设置保留备份入口',
  { timeout: 45000 },
  async (context) => {
    const browser = await launchBrowser(context)

    for (const [width, theme] of [
      [1280, 'dark'],
      [320, 'light'],
    ]) {
      const { page, errors } = await openFixturePage(browser, width, theme)

      await page.evaluate(() => window.openDockerSettingsFixture())

      const settings = page.getByRole('dialog', { name: '设置', exact: true })

      await settings
        .getByRole('button', { name: '备份与恢复', exact: true })
        .waitFor()

      assert.equal(
        await settings
          .getByRole('button', { name: '代理', exact: true })
          .count(),
        0,
      )

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test(
  '智能体设置的滚动条靠右，编辑区保留边距',
  { timeout: 45000 },
  async (context) => {
    const browser = await launchBrowser(context)

    for (const width of [900, 390, 320]) {
      const { page, errors } = await openFixturePage(browser, width, 'dark')

      await page.setViewportSize({ width, height: 380 })

      await page.getByRole('button', { name: '打开设置' }).click()
      const settings = page.getByRole('dialog', { name: '设置', exact: true })

      await settings
        .getByRole('button', { name: '智能体', exact: true })
        .click()
      const editor = settings.getByRole('textbox', { name: '智能体提示词' })
      const { scrollbarInset, contentInset, overflows } = await editor.evaluate(
        (input) => {
          const scroll = input.closest('.prompt-editor-scroll')
          const dialog = input.closest('.app-form-dialog')

          return {
            scrollbarInset:
              dialog.getBoundingClientRect().right -
              scroll.getBoundingClientRect().right,
            contentInset:
              scroll.getBoundingClientRect().right -
              input.getBoundingClientRect().right,
            overflows: scroll.scrollHeight > scroll.clientHeight,
          }
        },
      )

      assert.ok(scrollbarInset >= 0 && scrollbarInset <= 2)

      assert.ok(contentInset >= 8)

      assert.ok(overflows)

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test(
  '右栏合并默认智能体选项，切换后只显示当前智能体的进展',
  { timeout: 35000 },
  async (context) => {
    const browser = await launchBrowser(context)
    const { page, errors } = await openFixturePage(browser, 1280, 'dark')
    const panel = page.getByRole('region', { name: '智能体', exact: true })
    const followDefault = panel.getByRole('button', {
      name: '跟随默认 · AI全栈',
      exact: true,
    })

    await page.evaluate(() => window.enableSoulPreviewFixture())

    assert.equal(await followDefault.getAttribute('aria-pressed'), 'true')

    assert.equal(
      await panel.getByRole('button', { name: 'AI全栈', exact: true }).count(),
      0,
    )

    await panel.getByRole('button', { name: '代码审查', exact: true }).click()

    await panel.getByText('审查后的下一步', { exact: true }).waitFor()

    assert.equal(await followDefault.getAttribute('aria-pressed'), 'false')

    await followDefault.click()

    assert.equal(await followDefault.getAttribute('aria-pressed'), 'true')

    await panel
      .getByText('审查后的下一步', { exact: true })
      .waitFor({ state: 'hidden' })

    assert.deepEqual(errors, [])
  },
)

test(
  'MCP 连接显示自动修复绑定的项目名',
  { timeout: 45000 },
  async (context) => {
    const browser = await launchBrowser(context)

    for (const width of [1280, 390]) {
      const { page, errors } = await openFixturePage(browser, width, 'dark')

      await page.getByRole('button', { name: '打开工具抽屉' }).click()

      await page.getByRole('button', { name: 'MCP 连接', exact: true }).click()

      const dialog = page.getByRole('dialog', { name: 'MCP 连接' })

      await dialog.getByText('示例项目', { exact: true }).waitFor()

      const binding = dialog.getByText('自动修复已绑定到「html 测试」', {
        exact: true,
      })

      await binding.waitFor()

      assert.ok(
        await binding.evaluate((text) => text.scrollWidth <= text.clientWidth),
      )

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test('右栏内存监控同步显示上下行速率，采样中断后清空旧值', async (context) => {
  const browser = await launchBrowser(context)

  for (const theme of ['dark', 'light']) {
    const { page } = await openFixturePage(browser, 1280, theme)
    const panel = page.getByRole('region', { name: '内存监控' })
    const upload = panel.locator('.right-panel-upload')
    const download = panel.locator('.right-panel-download')

    assert.equal((await upload.innerText()).trim(), '↑ 上行 8.0 kB/s')

    assert.equal((await download.innerText()).trim(), '↓ 下行 54.0 kB/s')

    assert.equal(
      (await upload.boundingBox()).y,
      (await download.boundingBox()).y,
    )

    await page.evaluate(() =>
      window.setHeaderResource({
        network: { uploadBytesPerSecond: 0, downloadBytesPerSecond: 2500000 },
      }),
    )

    assert.equal((await upload.innerText()).trim(), '↑ 上行 0 B/s')

    assert.equal((await download.innerText()).trim(), '↓ 下行 2.5 MB/s')

    await page.evaluate(() => window.setHeaderResource(null))

    assert.equal((await upload.innerText()).trim(), '↑ 上行 —')

    assert.equal((await download.innerText()).trim(), '↓ 下行 —')

    await page.close()
  }
})

test(
  '状态指标保持紧凑单行，网速可从资源详情查看',
  { timeout: 120000 },
  async (context) => {
    const browser = await launchBrowser(context)

    for (const width of [1280, 900, 390, 320]) {
      for (const theme of ['dark', 'light']) {
        const { page } = await openFixturePage(browser, width, theme)
        const metrics = page.getByRole('group', { name: '状态指标' })
        const status = await metrics.boundingBox()
        const tools = await page
          .getByRole('button', { name: '打开工具抽屉' })
          .boundingBox()
        const settings = await page
          .getByRole('button', { name: '打开设置' })
          .boundingBox()

        assert.ok(
          status.width <= (width < 700 ? 150 : 240),
          `${width}px 视口的状态栏实际宽度为 ${status.width}px`,
        )

        assert.ok(status.x + status.width <= tools.x)

        assert.ok(
          Math.abs(
            status.y + status.height / 2 - (tools.y + tools.height / 2),
          ) <= 1,
          `${width}px 视口的状态指标和工具应居中对齐`,
        )

        assert.ok(tools.x + tools.width <= settings.x)

        assert.ok(settings.x + settings.width <= width)

        assert.doesNotMatch(
          await metrics.textContent(),
          new RegExp('[↓↑]|B\\/s'),
        )

        assert.equal(
          await metrics.locator('.quota-percent').isVisible(),
          width !== 320,
        )

        if (theme === 'dark') {
          const directory = resolve(root, '.cache/plugin-drawer-tests')

          await mkdir(directory, { recursive: true })

          await page.locator('.workspace-header').screenshot({
            path: resolve(directory, `compact-status-${width}.png`),
          })
        }

        await metrics
          .getByRole('button', { name: new RegExp('查看电脑资源') })
          .click()

        const resources = page.getByRole('dialog', { name: '电脑资源' })

        await resources
          .getByRole('button', { name: '网络', exact: true })
          .click()

        await resources.getByText('↓ 54.0 kB/s', { exact: true }).waitFor()

        await resources.getByText('↑ 8.0 kB/s', { exact: true }).waitFor()

        await page.close()
      }
    }
  },
)

/** 检查工具抽屉在指定视口的交互和布局。
 * @param page 测试中的浏览器页面。
 * @param width 可用宽度，单位为像素。
 * @param theme 当前界面主题。
 * @param height 可用高度，单位为像素。
 */
async function checkToolActions(page, width, theme, height) {
  assert.equal(await page.locator('.plugin-remove').count(), 0)
  const add = page.getByRole('button', { name: '添加工具', exact: true })
  const footer = page.locator('.app-form-dialog-footer')

  assert.equal(await footer.locator('.plugin-add').count(), 1)

  assert.equal(await page.getByPlaceholder('粘贴电脑上的文件夹路径').count(), 0)

  const primary = await add.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  )

  assert.notEqual(primary, 'rgba(0, 0, 0, 0)')

  const chooserPending = page.waitForEvent('filechooser')

  await add.click()

  const chooser = await chooserPending

  assert.equal(chooser.isMultiple(), false)

  assert.ok((await chooser.element().getAttribute('accept')).includes('.zip'))

  await chooser.setFiles({
    name: '仓储.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from('zip'),
  })

  await page.getByText('工具已添加，启用后可使用', { exact: true }).waitFor()

  assert.equal(
    await page.locator('.plugin-choice').filter({ hasText: '仓储' }).count(),
    1,
  )

  assert.ok((await add.boundingBox()).y >= height - 70, '添加操作固定在底部')

  await page.mouse.move(0, 0)
  const remove = page.getByRole('button', { name: '删除仓储' })

  await remove.scrollIntoViewIfNeeded()
  const touch = await page.evaluate(() => matchMedia('(hover: none)').matches)

  if (!touch) {
    assert.equal(
      await remove.evaluate((el) => getComputedStyle(el).opacity),
      '0',
    )

    await page.locator('.plugin-choice').filter({ hasText: '仓储' }).hover()
  }

  assert.equal(await remove.evaluate((el) => getComputedStyle(el).opacity), '1')

  if (width === 1280 || width === 390) {
    const directory = resolve(root, '.cache/plugin-drawer-tests')

    await mkdir(directory, { recursive: true })

    await page.screenshot({
      path: resolve(directory, `manage-${width}-${theme}.png`),
    })
  }

  const row = page.locator('.plugin-list-row').filter({ hasText: '仓储' })
  const before = await row.boundingBox()
  const corner = await remove.boundingBox()

  assert.ok(
    corner.y <= before.y && corner.x + corner.width >= before.x + before.width,
  )

  if (touch) {
    await remove.tap()
  } else {
    await remove.click()
  }
  const confirmation = page.getByRole('dialog', { name: '删除工具' })

  await confirmation.getByText(new RegExp('仓储.*所有会话')).waitFor()

  assert.deepEqual(await row.boundingBox(), before)

  if (width === 390) {
    await page.waitForTimeout(250)

    await page.screenshot({
      path: resolve(root, '.cache/plugin-drawer-tests/remove-390.png'),
    })
  }

  await confirmation.getByRole('button', { name: '取消', exact: true }).click()

  assert.equal(await remove.count(), 1)

  await remove.focus()

  assert.equal(await remove.evaluate((el) => getComputedStyle(el).opacity), '1')

  await remove.press('Enter')

  await page.getByRole('button', { name: '确认删除' }).click()

  await page.getByText('工具已删除', { exact: true }).waitFor()

  assert.equal(await remove.count(), 0)
}

test(
  '工具列表直接添加、开关启停、右上角悬浮删除并弹窗确认',
  { timeout: 60000 },
  async (context) => {
    const browser = await launchBrowser(context)

    for (const [width, theme] of [
      [1280, 'dark'],
      [390, 'light'],
      [320, 'dark'],
    ]) {
      const { page, errors, height } = await openFixturePage(
        browser,
        width,
        theme,
        width < 500,
      )

      await page.getByRole('button', { name: '打开工具抽屉' }).click()

      await page.locator('.plugin-choice').first().waitFor()

      assert.equal(await page.getByText('管理工具').count(), 0)
      const toggle = page.getByRole('switch', { name: '启用MCP 连接' })

      if (width === 1280) {
        const name = page.locator('.plugin-choice').first()

        await name.hover()

        assert.equal(
          await name.evaluate((el) => getComputedStyle(el).backgroundColor),
          'rgba(0, 0, 0, 0)',
        )
      }

      await toggle.scrollIntoViewIfNeeded()

      await page.evaluate(() => {
        window.delayToggle = true

        window.sawLoading = false
        const panel = document.querySelector('.plugin-panel')

        new MutationObserver(() => {
          if (panel.textContent.includes('加载中')) {
            window.sawLoading = true
          }
        }).observe(panel, {
          childList: true,
          subtree: true,
          characterData: true,
        })
      })
      const initial = await toggle.getAttribute('aria-checked')

      for (const expected of [String(initial !== 'true'), initial]) {
        const before = await toggle.boundingBox()
        const previous = await toggle.getAttribute('aria-checked')

        await toggle.click()

        await page.waitForFunction(() => !!window.finishToggle)

        assert.equal(await toggle.getAttribute('aria-checked'), previous)

        assert.equal(
          await page.locator('.plugin-list-row :disabled.app-switch').count(),
          0,
        )

        assert.deepEqual(await toggle.boundingBox(), before)

        await page.evaluate(() => {
          window.finishToggle()

          window.finishToggle = undefined
        })

        await page
          .locator('.plugin-list-row')
          .filter({ hasText: 'MCP 连接' })
          .locator('[role=switch][aria-checked="' + expected + '"]')
          .waitFor()

        await page.waitForTimeout(220)

        assert.deepEqual(await toggle.boundingBox(), before)

        assert.equal(await page.evaluate(() => window.sawLoading), false)

        assert.equal(
          await page.getByRole('dialog', { name: '工具', exact: true }).count(),
          1,
        )
      }

      await checkToolActions(page, width, theme, height)

      assert.deepEqual(errors, [])

      await page.close()
    }
  },
)

test(
  '工具抽屉贴右加宽，真实 H5 输入可点击编辑且密码遮蔽，窄屏和明暗主题均不溢出',
  { timeout: 120000 },
  async (context) => {
    const source = await readFile(
      resolve(mobile, 'src/pages/workspace/index.vue'),
      'utf8',
    )
    const header = source.slice(
      source.indexOf('<view class="header-tool-actions">'),
      source.indexOf(
        '</view>',
        source.indexOf('<view class="header-tool-actions">'),
      ),
    )

    assert.match(header, new RegExp('class="icon-button plugins-trigger"'))

    assert.match(header, new RegExp('<AppIcon name="plugin"'))

    const headerIcons = [
      ...header.matchAll(new RegExp('<AppIcon[^>]*name="([^"]+)"', 'g')),
    ].map((match) => match[1])

    assert.deepEqual(headerIcons.slice(-3), ['plugin', 'menu', 'settings'])

    const composerSource = new RegExp(
      '<ComposerBar\\b[\\s\\S]*?\\n {6}\\/>',
    ).exec(source)?.[0]

    assert.ok(composerSource, '输入组件保持独立，不承载插件占位行')

    assert.doesNotMatch(composerSource, new RegExp('PluginOutlet'))

    assert.match(source, new RegExp('@setup="openSettings\\(\'cli\'\\)"'))

    assert.match(
      source,
      new RegExp("@open-resources=\"resourceDetails(?:Visible = true|Section = 'sessions')\""),
    )

    const browser = await launchBrowser(context)

    for (const width of [1280, 900, 390, 320]) {
      for (const theme of ['dark', 'light']) {
        const { page, errors, height } = await openFixturePage(
          browser,
          width,
          theme,
        )

        const rightPanel = page.getByRole('complementary', { name: '三屏右栏' })

        assert.equal(await rightPanel.count(), width === 1280 ? 1 : 0)

        const composer = await page.locator('.test-composer').boundingBox()
        const diff = await page.locator('.test-diff').boundingBox()

        assert.ok(composer.y - diff.y - diff.height <= 9)

        const trigger = await page
          .getByRole('button', { name: '打开工具抽屉' })
          .boundingBox()

        assert.ok(
          trigger.x + trigger.width <= width,
          '窄屏标题栏仍能直接看到工具入口',
        )

        const settings = await page
          .getByRole('button', { name: '打开设置' })
          .boundingBox()

        const thermometer = await page
          .locator('.thermometer-interior')
          .boundingBox()
        const level = await page.locator('.thermometer-level').boundingBox()

        assert.ok(Math.abs(level.height / thermometer.height - 0.43) < 0.01)

        assert.ok(
          Math.abs(
            level.y + level.height - thermometer.y - thermometer.height,
          ) < 1,
        )

        assert.equal(
          await page
            .locator('.thermometer-bulb')
            .evaluate((element) => getComputedStyle(element).backgroundColor),
          await page
            .locator('.computer-temperature')
            .evaluate((element) => getComputedStyle(element).color),
        )

        assert.ok(
          settings.x >= trigger.x + trigger.width,
          '设置位于工具入口右侧：' +
            JSON.stringify({ width, theme, trigger, settings }),
        )

        assert.ok(settings.x + settings.width <= width, '设置保持可见')

        const metric = page.locator('.computer-memory')
        const layoutCompact = width < 700

        assert.equal(
          await metric.locator('.memory-usage').count(),
          layoutCompact ? 0 : 1,
        )

        if (!layoutCompact) {
          assert.equal((await metric.innerText()).trim(), '75%')
        }

        assert.equal(
          await page.locator('.temperature-value, .battery-percent').count(),
          layoutCompact ? 0 : 2,
        )

        if (width === 1280) {
          const measurements = page.locator(
            '.header-metrics > *, .header-tool-actions .icon-button',
          )
          /** 读取资源按钮与相邻顶栏控件的横向位置。 */
          const positions = () =>
            measurements.evaluateAll((elements) =>
              elements.map((element) => {
                const { x, width } = element.getBoundingClientRect()

                return { x, width }
              }),
            )
          const initial = await positions()

          const spacing = await metric.evaluate((button) => {
            const parts = [...button.children].map((child) =>
              child.getBoundingClientRect(),
            )
            const bounds = button.getBoundingClientRect()

            return {
              left: parts[0].left - bounds.left,
              gaps: parts
                .slice(1)
                .map((part, index) => part.left - parts[index].right),
            }
          })

          assert.ok(spacing.left >= 0 && spacing.left <= 6, '读数整体靠左')

          assert.ok(
            spacing.gaps.every((gap) => gap >= 0 && gap <= 6),
            '读数和图标紧凑排列',
          )

          await page.evaluate(() =>
            window.setHeaderResource({
              availableBytes: 0,
              network: {
                downloadBytesPerSecond: 999900000000,
                uploadBytesPerSecond: 999900000000,
              },
            }),
          )

          assert.equal((await metric.innerText()).trim(), '100%')

          assert.equal(
            await metric
              .locator('.memory-usage')
              .evaluate((value) => value.scrollWidth <= value.clientWidth),
            true,
          )

          assert.deepEqual(
            await positions(),
            initial,
            '量级变化时顶栏位置保持固定',
          )

          await page.evaluate(() => window.setHeaderResource(null))

          assert.equal((await metric.innerText()).trim(), '—')

          assert.deepEqual(
            await positions(),
            initial,
            '无采样值时顶栏位置保持固定',
          )

          await page.evaluate(() => window.setHeaderResource({}))
        }

        for (const name of ['quota', 'plugin']) {
          const icon = page.locator(
            `.header-actions img[src="/static/icons/${name}.svg"]`,
          )

          assert.equal(
            await icon.evaluate(async (image) => {
              await image.decode()

              return image.complete && image.naturalWidth > 0
            }),
            true,
          )
        }

        const memoryMask = await metric
          .locator('.memory-symbol')
          .evaluate(async (icon) => {
            const mask = getComputedStyle(icon, '::before').maskImage
            const image = new Image()

            image.src = mask.slice(5, -2)

            await image.decode()

            return mask
          })

        assert.match(
          memoryMask,
          new RegExp('\\/static\\/icons\\/memory-status\\.svg'),
        )

        if (
          (width === 390 || width === 900 || width === 1280) &&
          theme === 'dark'
        ) {
          const directory = resolve(root, '.cache/plugin-drawer-tests')

          await mkdir(directory, { recursive: true })

          await page.locator('.workspace-header').screenshot({
            path: resolve(
              directory,
              width === 390
                ? 'header-icons.png'
                : width === 900
                  ? 'resource-header-medium.png'
                  : 'resource-header-wide.png',
            ),
          })
        }

        await metric.click()

        const resources = page.getByRole('dialog', {
          name: '电脑资源',
          exact: true,
        })

        await resources.getByText('384.0 MiB', { exact: true }).waitFor()

        assert.equal(
          await resources
            .locator('.resource-summary .memory-symbol')
            .evaluate((icon) => getComputedStyle(icon, '::before').maskImage),
          memoryMask,
        )

        const resourceHeight = await resources.evaluate(
          (element) => element.offsetHeight,
        )

        assert.equal(resourceHeight, Math.min(800, height - 32))

        assert.equal(
          await resources.evaluate((element) => element.offsetWidth),
          Math.min(600, width - 32),
        )

        const resourceText = await resources.textContent()

        assert.match(
          resourceText,
          new RegExp('正在运行的会话.*排查登录超时.*共享 PID 701', 's'),
        )

        assert.match(resourceText, new RegExp('Claude.*128\\.0 MiB', 's'))

        assert.doesNotMatch(resourceText, new RegExp('系统进程|累计接收'))

        assert.equal(
          await resources
            .getByRole('button', { name: '会话', exact: true })
            .getAttribute('aria-pressed'),
          'true',
        )

        const resourceTabs = resources.getByRole('group', { name: '资源类别' })

        assert.equal(
          await resourceTabs.locator('.segment-indicator').count(),
          1,
        )

        assert.equal(
          await resources.evaluate(
            (dialog) => dialog.scrollWidth <= dialog.clientWidth,
          ),
          true,
        )

        if (width === 390 && theme === 'dark') {
          await resources.screenshot({
            path: resolve(
              root,
              '.cache/plugin-drawer-tests/resource-sessions.png',
            ),
          })
        }

        await resources
          .getByRole('button', { name: '进程', exact: true })
          .click()

        await resources.getByText('mysqld', { exact: true }).waitFor()

        const resourceScroll = resources.locator('.resource-scroll')
        const tabsTop = await resourceTabs.evaluate(
          (element) => element.offsetTop,
        )

        const memoryRightGap = await resourceScroll.evaluate((element) => {
          const scrollBounds = element.getBoundingClientRect()
          const valueBounds = element
            .querySelector('.resource-value')
            .getBoundingClientRect()

          return (
            element.clientWidth -
            (valueBounds.right - scrollBounds.left) *
              (element.offsetWidth / scrollBounds.width)
          )
        })

        assert.ok(memoryRightGap >= 11, '内存数值与滚动条之间保留间距')

        if (width === 1280 && theme === 'dark') {
          await resources.screenshot({
            path: resolve(
              root,
              '.cache/plugin-drawer-tests/resource-processes.png',
            ),
          })
        }

        await resources
          .getByText('worker-11', { exact: true })
          .scrollIntoViewIfNeeded()

        assert.ok(
          await resourceScroll.evaluate((element) => element.scrollTop > 0),
        )

        assert.equal(
          await resourceTabs.evaluate((element) => element.offsetTop),
          tabsTop,
        )

        assert.equal(
          await resources.evaluate((element) => element.offsetHeight),
          resourceHeight,
        )

        assert.match(
          await resources.textContent(),
          new RegExp('系统进程.*mysqld.*512\\.0 MiB', 's'),
        )

        await resources
          .getByRole('button', { name: '网络', exact: true })
          .click()

        await resources.getByText('↓ 54.0 kB/s', { exact: true }).waitFor()

        assert.equal(
          await resourceScroll.evaluate((element) => element.scrollTop),
          0,
        )

        assert.equal(
          await resources.evaluate((element) => element.offsetHeight),
          resourceHeight,
        )

        assert.match(
          await resources.textContent(),
          new RegExp('↑ 8\\.0 kB\\/s.*累计接收.*30\\.0 MB.*10\\.0 MB', 's'),
        )

        assert.equal(
          await resources.getByText('mysqld', { exact: true }).count(),
          0,
        )

        await resources.getByRole('button', { name: '关闭电脑资源' }).click()

        await resources.waitFor({ state: 'hidden' })

        if (width === 900) {
          await page.close()
          continue
        }

        if (width === 1280) {
          const sidePanel = page.getByRole('complementary', {
            name: '三屏右栏',
          })
          const memoryEntry = sidePanel.getByRole('button', {
            name: '打开电脑资源',
          })
          const promptEntry = sidePanel.getByRole('button', {
            name: '打开智能体设置',
          })

          assert.deepEqual(
            await memoryEntry.locator('.memory-symbol').evaluate((icon) => ({
              width: icon.getBoundingClientRect().width,
              mask: getComputedStyle(icon, '::before').maskImage,
            })),
            { width: 22, mask: memoryMask },
          )

          for (const entry of [memoryEntry, promptEntry]) {
            assert.equal(await entry.getAttribute('data-tooltip'), '')

            await checkTextHover(entry)
          }

          await sidePanel.screenshot({
            path: resolve(
              root,
              '.cache/plugin-drawer-tests',
              'right-panel-hover-' + theme + '.png',
            ),
          })

          await checkTextHover(
            sidePanel.getByRole('button', {
              name: '跟随默认 · AI全栈',
              exact: true,
            }),
          )

          await memoryEntry.click()

          await resources.getByText('排查登录超时').waitFor()

          assert.equal(
            await page
              .getByRole('dialog', { name: '设置', exact: true })
              .isVisible(),
            false,
          )

          await resources.getByRole('button', { name: '关闭电脑资源' }).click()

          await resources.waitFor({ state: 'hidden' })

          const modelTrigger = page.getByRole('button', {
            name: new RegExp('^模型设置'),
          })

          await modelTrigger.click()

          const promptPicker = page.getByRole('dialog', {
            name: '模型与智能体',
          })
          const defaultPrompt = promptPicker.getByRole('button', {
            name: new RegExp('^跟随默认\\s*AI全栈$'),
          })

          assert.equal(await defaultPrompt.getAttribute('title'), null)

          await checkTextHover(defaultPrompt)

          await promptPicker.screenshot({
            path: resolve(
              root,
              '.cache/plugin-drawer-tests',
              'prompt-hover-' + theme + '.png',
            ),
          })

          await defaultPrompt.click()

          await promptPicker.waitFor({ state: 'hidden' })
        }

        if (theme === 'dark') {
          await page.getByRole('button', { name: '打开设置' }).click()

          const settings = page.getByRole('dialog', {
            name: '设置',
            exact: true,
          })
          const cliUpdates = settings.getByRole('button', { name: '检查更新' })
          const computerConfiguration = settings.getByRole('region', {
            name: '电脑配置',
          })
          const resourceSwitch = settings.getByRole('switch', {
            name: '资源监控',
            exact: true,
          })

          await settings
            .getByRole('button', { name: '工具', exact: true })
            .click()

          await cliUpdates.waitFor()

          if (width === 1280) {
            await page.evaluate(() => window.connectSettings())

            const gemini = settings
              .locator('.updates-row')
              .filter({ hasText: 'Gemini CLI' })
            const download = gemini.getByRole('button', {
              name: '下载',
              exact: true,
            })

            await download.waitFor()

            assert.equal(
              await page.evaluate(() => window.cliDownload),
              undefined,
            )

            await settings.screenshot({
              path: resolve(
                root,
                '.cache/plugin-drawer-tests',
                'settings-gemini.png',
              ),
            })

            await download.click()

            await gemini.getByRole('button', { name: '下载中…' }).waitFor()

            assert.equal(
              await page.evaluate(() => window.cliDownload),
              'gemini',
            )
          }

          assert.equal(await computerConfiguration.isVisible(), false)

          assert.equal(await resourceSwitch.isVisible(), false)

          await settings
            .getByRole('button', { name: '配置', exact: true })
            .click()

          await computerConfiguration.waitFor()

          assert.equal(await cliUpdates.isVisible(), false)

          assert.equal(await resourceSwitch.isVisible(), false)

          await settings
            .getByRole('button', { name: '功能', exact: true })
            .click()

          await resourceSwitch.waitFor()

          await settings
            .getByRole('textbox', { name: '读取间隔（秒）' })
            .waitFor()

          assert.equal(await cliUpdates.isVisible(), false)

          assert.equal(await computerConfiguration.isVisible(), false)

          if (width === 1280 || width === 320) {
            await settings.screenshot({
              path: resolve(
                root,
                '.cache/plugin-drawer-tests',
                'settings-features-' + width + '.png',
              ),
            })
          }

          const promptsMenu = settings.getByRole('button', {
            name: '智能体',
            exact: true,
          })

          await promptsMenu.click()

          if (width > 600) {
            const positions = await settings
              .locator('.settings-category')
              .evaluateAll((buttons) =>
                buttons.map((button) => {
                  const icon = button
                    .querySelector('img')
                    .getBoundingClientRect()
                  const label = button
                    .querySelector('text')
                    .getBoundingClientRect()

                  return {
                    iconLeft: icon.left,
                    labelLeft: label.left,
                    centerOffset: Math.abs(
                      icon.top + icon.height / 2 - label.top - label.height / 2,
                    ),
                  }
                }),
              )

            assert.equal(
              new Set(positions.map((position) => position.iconLeft)).size,
              1,
            )

            assert.equal(
              new Set(positions.map((position) => position.labelLeft)).size,
              1,
            )

            assert.ok(positions.every((position) => position.centerOffset < 1))
          }

          assert.equal(
            await promptsMenu.locator('.settings-category-label').isVisible(),
            width > 600,
          )

          assert.equal(
            await promptsMenu
              .locator('img[src="/static/icons/file.svg"]')
              .evaluate(async (icon) => {
                await icon.decode()

                return icon.naturalWidth > 0
              }),
            true,
          )

          const editor = settings.getByRole('textbox', { name: '智能体提示词' })

          assert.equal(await editor.getAttribute('maxlength'), '16000')

          assert.match(
            await editor.inputValue(),
            new RegExp('^# 全栈开发与验收 V4\\.7\\n'),
          )

          const categoryHeading = settings.locator(
            '.prompt-category-pane .prompt-settings-heading',
          )
          const categoryTop = (await categoryHeading.boundingBox()).y

          assert.equal(
            (await editor.boundingBox()).height,
            Math.min(height - 285, 380),
          )

          await editor.hover()

          await page.mouse.wheel(0, 350)

          await page.waitForFunction(
            () => document.querySelector('.instructions-input').scrollTop > 0,
          )

          assert.equal((await categoryHeading.boundingBox()).y, categoryTop)

          assert.equal(
            await settings.locator('.settings-scroll').isVisible(),
            false,
          )

          await settings.getByRole('button', { name: '新增智能体' }).click()

          await settings
            .getByRole('textbox', { name: '智能体名称' })
            .fill('代码审查')

          await settings
            .getByRole('button', { name: '添加', exact: true })
            .click()

          await editor.fill('先列缺陷。')

          assert.equal(
            await settings.locator('.settings-categories').evaluate((nav) => {
              const panel = nav.closest('.app-form-dialog')
              const bounds = panel.getBoundingClientRect()
              const editor = panel
                .querySelector('.prompt-editor')
                .getBoundingClientRect()
              const categories = panel
                .querySelector('.prompt-category-pane')
                .getBoundingClientRect()

              return (
                Math.abs(bounds.left + bounds.width / 2 - innerWidth / 2) < 2 &&
                Math.abs(bounds.top + bounds.height / 2 - innerHeight / 2) <
                  2 &&
                nav.getBoundingClientRect().right <= categories.left &&
                categories.right <= editor.left &&
                editor.right <= bounds.right
              )
            }),
            true,
          )

          if (width === 1280 || width === 390) {
            await settings.screenshot({
              path: resolve(
                root,
                '.cache/plugin-drawer-tests',
                width === 1280
                  ? 'prompt-settings.png'
                  : 'prompt-settings-compact.png',
              ),
            })
          }

          await settings
            .getByRole('button', { name: '保存设置', exact: true })
            .click()

          await settings.waitFor({ state: 'hidden' })

          await page
            .getByRole('button', { name: new RegExp('^模型设置') })
            .click()

          const chooser = page.getByRole('dialog', { name: '模型与智能体' })

          const promptChoice = chooser.getByRole('button', {
            name: '代码审查',
            exact: true,
          })

          await promptChoice.waitFor()

          assert.equal(await promptChoice.getAttribute('title'), null)

          await checkTextHover(promptChoice)

          assert.equal(
            await chooser.evaluate((panel) => {
              const models = panel
                .querySelector('.model-choice-pane')
                .getBoundingClientRect()
              const prompts = panel
                .querySelector('.prompt-choice-pane')
                .getBoundingClientRect()

              const bounds = panel.getBoundingClientRect()

              return (
                bounds.left >= 0 &&
                bounds.right <= innerWidth &&
                models.right <= prompts.left &&
                prompts.right <= bounds.right
              )
            }),
            true,
          )

          if (width < 700) {
            assert.ok((await promptChoice.boundingBox())?.height >= 40)

            await chooser.screenshot({
              animations: 'disabled',
              path: resolve(
                root,
                '.cache/plugin-drawer-tests',
                'session-prompt-picker-' + width + '.png',
              ),
            })
          }

          await promptChoice.click()

          await chooser.waitFor({ state: 'hidden' })

          await page.getByRole('button', { name: '提交测试问题' }).click()

          assert.equal(
            await page.evaluate(
              () => window.promptTurn.settings.customInstructions,
            ),
            '先列缺陷。',
          )

          if (width === 1280) {
            await page
              .getByRole('button', { name: new RegExp('^模型设置') })
              .click()

            await promptChoice.waitFor()

            assert.equal(
              await promptChoice.getAttribute('aria-pressed'),
              'true',
            )

            await chooser.screenshot({
              path: resolve(
                root,
                '.cache/plugin-drawer-tests/session-prompt-picker.png',
              ),
            })

            await chooser
              .getByRole('button', { name: '管理智能体', exact: true })
              .click()

            await editor.waitFor()

            await settings.getByRole('button', { name: '关闭设置' }).click()

            await settings.waitFor({ state: 'hidden' })
            const promptSelect = rightPanel.getByRole('button', {
              name: '跟随默认 · AI全栈',
              exact: true,
            })
            const reviewPrompt = rightPanel.getByRole('button', {
              name: '代码审查',
              exact: true,
            })

            assert.match(await rightPanel.innerText(), new RegExp('75%'))

            assert.equal(
              await rightPanel
                .locator('.right-panel-meter-fill')
                .evaluate(
                  (fill) =>
                    fill.getBoundingClientRect().width /
                    fill.parentElement.getBoundingClientRect().width,
                ),
              0.75,
            )

            assert.equal(
              await reviewPrompt.getAttribute('aria-pressed'),
              'true',
            )

            assert.equal(
              await promptSelect.getAttribute('aria-pressed'),
              'false',
            )

            assert.ok((await promptSelect.boundingBox())?.height >= 40)

            const memoryPanel = rightPanel.getByRole('region', {
              name: '内存监控',
            })
            const promptPanel = rightPanel.getByRole('region', {
              name: '智能体',
            })
            const workspaceMain = page.locator('.workspace-main')
            const fullWidth = (await workspaceMain.boundingBox()).width

            assert.equal(fullWidth, width)

            assert.equal(
              await rightPanel.evaluate(
                (element) => getComputedStyle(element).position,
              ),
              'absolute',
            )

            for (const panel of [memoryPanel, promptPanel]) {
              assert.equal(
                await panel.evaluate(
                  (element) => getComputedStyle(element).borderRadius,
                ),
                '10px',
              )
            }

            const memoryContent = memoryPanel.locator('.right-panel-reveal')
            const expanded = await memoryPanel.boundingBox()

            assert.equal(width - expanded.x - expanded.width, 10)

            if (theme === 'light') {
              await page.emulateMedia({ reducedMotion: 'reduce' })
            }

            await memoryContent.evaluate((element) => {
              element.addEventListener('transitionrun', (event) => {
                if (event.propertyName === 'grid-template-rows') {
                  element.dataset.animated = 'true'
                }
              })
            })

            await memoryPanel
              .getByRole('button', { name: '收起内存监控' })
              .click()

            await page.waitForFunction(() => {
              const card = document.querySelector(
                '.right-panel-section-collapsed',
              )
              const body = card?.querySelector('.right-panel-reveal')

              return (
                card?.getBoundingClientRect().width === 40 &&
                body?.getBoundingClientRect().height === 0
              )
            })

            const edge = await memoryPanel.boundingBox()

            assert.ok(edge)

            assert.equal(edge.width, 40)

            assert.equal(edge.x + edge.width, expanded.x + expanded.width)

            assert.equal(
              await memoryContent.getAttribute('data-animated'),
              theme === 'light' ? null : 'true',
            )

            assert.equal(await promptSelect.count(), 1)

            await promptPanel
              .getByRole('button', { name: '收起智能体切换' })
              .click()

            await page.waitForFunction(
              () =>
                document
                  .querySelector('.right-panel-rail')
                  ?.getBoundingClientRect().width === 40,
            )

            assert.equal((await rightPanel.boundingBox())?.width, 40)

            const collapsedPrompt = await promptPanel.boundingBox()

            assert.equal(
              collapsedPrompt.x + collapsedPrompt.width,
              edge.x + edge.width,
            )

            assert.equal((await workspaceMain.boundingBox()).width, fullWidth)

            await promptSelect.waitFor({ state: 'hidden' })

            await promptPanel
              .getByRole('button', { name: '展开智能体切换' })
              .click()

            await promptSelect.waitFor({ state: 'visible' })

            assert.equal((await memoryPanel.boundingBox())?.width, 40)

            await memoryPanel
              .getByRole('button', { name: '展开内存监控' })
              .click()

            const promptSettings = promptPanel.getByRole('button', {
              name: '打开智能体设置',
            })

            await promptSettings.press('Enter')

            await settings
              .getByRole('button', {
                name: '智能体',
                exact: true,
                pressed: true,
              })
              .waitFor()

            await settings.getByRole('button', { name: '关闭设置' }).click()

            await settings.waitFor({ state: 'hidden' })

            await promptSelect.click()

            assert.equal(
              await promptSelect.getAttribute('aria-pressed'),
              'true',
            )

            await page.getByRole('button', { name: '提交测试问题' }).click()

            assert.match(
              await page.evaluate(
                () => window.promptTurn.settings.customInstructions,
              ),
              new RegExp('^# 全栈开发与验收 V4\\.7\\n'),
            )

            await page.evaluate(() => window.addPromptChoices())

            const promptList = promptPanel.locator('.right-panel-prompts')
            const lastPrompt = promptPanel.getByRole('button', {
              name: '测试分类 11',
              exact: true,
            })

            await lastPrompt.scrollIntoViewIfNeeded()

            const scrollLayout = await promptList.evaluate((element) => ({
              height: element.clientHeight,
              scrollTop: element.scrollTop,
              itemGap:
                element.getBoundingClientRect().right -
                element.lastElementChild.getBoundingClientRect().right,
            }))

            assert.ok(scrollLayout.height <= 260 && scrollLayout.scrollTop > 0)

            assert.ok(scrollLayout.itemGap >= 8)

            await promptList.evaluate((element) => {
              element.scrollTop = 0
            })

            await rightPanel.screenshot({
              path: resolve(
                root,
                '.cache/plugin-drawer-tests/workspace-right-panel.png',
              ),
            })

            await page.getByRole('button', { name: '打开设置' }).click()

            await settings
              .getByRole('button', { name: '功能', exact: true })
              .click()

            await settings.getByRole('switch', { name: '常驻内存监控' }).click()

            assert.equal(await rightPanel.getByText('内存监控').count(), 0)

            assert.equal(await promptSelect.count(), 1)

            await settings.getByRole('switch', { name: '常驻内存监控' }).click()

            await settings.getByRole('switch', { name: '智能体切换' }).click()

            assert.equal(await rightPanel.getByText('内存监控').count(), 1)

            assert.equal(await promptSelect.count(), 0)

            await settings.getByRole('switch', { name: '常驻内存监控' }).click()

            assert.equal(await rightPanel.count(), 0)

            assert.equal((await workspaceMain.boundingBox()).width, fullWidth)

            await settings.getByRole('switch', { name: '常驻内存监控' }).click()

            await settings.getByRole('switch', { name: '智能体切换' }).click()

            await settings.getByRole('button', { name: '关闭设置' }).click()

            if (theme === 'light') {
              await page.emulateMedia({ reducedMotion: 'no-preference' })
            }
          }
        }

        await page.getByRole('button', { name: '打开工具抽屉' }).click()

        await page
          .getByRole('dialog', { name: '工具', exact: true })
          .waitFor({ state: 'visible' })

        assert.equal(await page.locator('.plugin-choice').count(), 36)

        assert.equal(
          await page.getByRole('switch', { name: '启用定时发送' }).count(),
          1,
        )

        const choice = page.locator('.plugin-choice').first()

        await choice.hover()

        const row = await choice.boundingBox()
        const name = await choice.locator('.plugin-name').boundingBox()
        const hoverStyle = await choice.evaluate((element) => ({
          radius: getComputedStyle(element).borderRadius,
          background: getComputedStyle(element).backgroundColor,
        }))

        assert.ok(name.x - row.x >= 11, '工具悬浮区域保留左右内边距')

        assert.equal(hoverStyle.radius, '12px', '工具条目与卡片圆角一致')

        assert.equal(hoverStyle.background, 'rgba(0, 0, 0, 0)')

        assert.equal(
          await page
            .locator('.app-form-dialog-body')
            .evaluate((body) => body.scrollHeight > body.clientHeight),
          true,
        )

        if (width === 1280 && theme === 'dark') {
          const directory = resolve(root, '.cache/plugin-drawer-tests')

          await mkdir(directory, { recursive: true })

          await page.waitForTimeout(220)

          await page.screenshot({ path: resolve(directory, 'tools-list.png') })
        }

        await page
          .locator('.plugin-choice')
          .filter({ hasText: '定时发送' })
          .click()

        const drawer = page.getByRole('dialog', { name: '定时发送' })

        try {
          await drawer.waitFor({ state: 'visible' })
        } catch {
          assert.fail(
            JSON.stringify({
              errors,
              html: await page.locator('#app').innerHTML(),
            }),
          )
        }

        await page.waitForTimeout(220)

        const bounds = await drawer.boundingBox()

        assert.ok(Math.abs(bounds.x + bounds.width - width) <= 2)

        assert.ok(Math.abs(bounds.width - Math.min(600, width)) <= 2)

        assert.ok(bounds.height >= 790)

        const message = page.locator('.plugin-field textarea').first()
        const context = drawer.locator('.plugin-context')

        assert.equal(
          (await context.locator('.plugin-muted').first().boundingBox()).x,
          (await message.locator('..').boundingBox()).x,
        )

        assert.equal(await message.inputValue(), '明天整理本周销售数据')

        assert.equal(
          await page
            .getByRole('button', { name: '预览 输入框截图.png', exact: true })
            .count(),
          1,
        )

        await page.evaluate(() => window.updateComposerDraft('输入框实时更新'))

        await page.waitForFunction(
          () =>
            document.querySelector('.plugin-field textarea').value ===
            '输入框实时更新',
        )

        await message.fill('定时表单独立编辑')

        await page.evaluate(() =>
          window.updateComposerDraft('输入框再次更新', true),
        )

        await page
          .getByRole('button', { name: '预览 输入框截图.png', exact: true })
          .waitFor({ state: 'detached' })

        assert.equal(await message.inputValue(), '定时表单独立编辑')

        for (const [label, value] of [
          ['名称', '新的接口工作台'],
          ['服务地址', 'http://127.0.0.1:47821/mcp'],
          ['Bearer 令牌', 'test-token'],
          ['调用超时（秒）', '240'],
        ]) {
          const field = page.locator('.plugin-field').filter({
            has: page.locator('.plugin-label').filter({ hasText: label }),
          })
          const input = field.locator('input')

          assert.equal(await input.count(), 1, await field.innerHTML())

          await input.scrollIntoViewIfNeeded()

          const outer = await field.locator('uni-input').boundingBox()
          const inner = await input.boundingBox()

          assert.equal(outer.height, 44, label + '保持完整输入高度')

          assert.ok(inner.height >= 22, label + '实际输入区域不被内边距挤没')

          if (label === '调用超时（秒）') {
            assert.equal(await input.inputValue(), '180')
          }

          await input.click()

          assert.equal(
            await input.evaluate(
              (element) => document.activeElement === element,
            ),
            true,
          )

          await input.fill(value)

          await input.press('Tab')

          assert.equal(await input.inputValue(), value)

          assert.equal(
            await input.getAttribute('type'),
            label === 'Bearer 令牌' ? 'password' : 'text',
          )

          if (label === 'Bearer 令牌') {
            const toggle = field.getByRole('button', {
              name: '显示Bearer 令牌',
            })
            const buttonBounds = await toggle.boundingBox()

            assert.ok(buttonBounds.width >= 40 && buttonBounds.height >= 40)

            assert.ok(
              buttonBounds.x >= outer.x &&
                buttonBounds.x + buttonBounds.width <= outer.x + outer.width,
            )

            await toggle.click()

            assert.equal(await input.getAttribute('type'), 'text')

            assert.equal(await input.inputValue(), value)

            await field.getByRole('button', { name: '隐藏Bearer 令牌' }).click()

            assert.equal(await input.getAttribute('type'), 'password')

            assert.equal(await input.inputValue(), value)
          }
        }

        await page.locator('.plugin-field').first().scrollIntoViewIfNeeded()

        assert.equal(
          await page
            .locator('body')
            .evaluate((body) => body.scrollWidth <= innerWidth),
          true,
        )

        assert.equal(
          await page.getByPlaceholder('粘贴电脑上的文件夹路径').count(),
          0,
        )

        const date = page.getByLabel('发送时间：日期', { exact: true })
        const time = page.getByLabel('发送时间：时间', { exact: true })

        await date.click()

        const calendar = page.getByRole('dialog', {
          name: '选择日期',
          exact: true,
        })
        const targetDate = calendar.getByRole('button', {
          name: '2030-06-07',
          exact: true,
        })

        await calendar.getByText('2030年1月', { exact: true }).waitFor()

        for (let month = 1; month < 6; month++) {
          await calendar
            .getByRole('button', { name: '下个月', exact: true })
            .click()
        }

        await targetDate.click()

        await time.click()

        const clock = page.getByRole('dialog', {
          name: '选择时间',
          exact: true,
        })

        await clock.getByLabel('小时', { exact: true }).fill('18')

        await clock.getByLabel('分钟', { exact: true }).fill('45')

        await clock.getByRole('button', { name: '确定', exact: true }).click()

        assert.equal(
          await date.locator('.datetime-value').textContent(),
          '2030-06-07',
        )

        assert.equal(
          await time.locator('.datetime-value').textContent(),
          '18:45',
        )

        const parts = await page.locator('.datetime-part').all()
        const datePart = await parts[0].boundingBox()
        const timePart = await parts[1].boundingBox()

        assert.ok(Math.abs(datePart.y - timePart.y) < 1)

        assert.equal(datePart.height, 44)

        assert.equal(timePart.height, 44)

        assert.ok(Math.abs(timePart.x - datePart.x - datePart.width - 8) < 1)

        for (const [index, value] of ['2030-06-07', '18:45'].entries()) {
          const display = parts[index].locator('.datetime-value')
          const bounds = await display.boundingBox()
          const icon = await parts[index].locator('.app-icon').boundingBox()

          assert.equal(await display.textContent(), value)

          assert.ok(
            Math.abs(bounds.y + bounds.height / 2 - icon.y - icon.height / 2) <
              1,
            '日期时间文字与图标垂直居中',
          )

          await parts[index].click({ trial: true })
        }

        await time.blur()

        const picker = await page.locator('.app-datetime-picker').boundingBox()

        assert.ok(picker.x >= bounds.x && picker.x + picker.width <= width)

        assert.deepEqual(
          await page.locator('.test-composer').boundingBox(),
          composer,
        )

        if (
          (theme === 'dark' && width !== 320) ||
          (theme === 'light' && width === 390)
        ) {
          const directory = resolve(root, '.cache/plugin-drawer-tests')

          await mkdir(directory, { recursive: true })

          await page.screenshot({
            path: resolve(
              directory,
              `drawer-${width}${theme === 'light' ? '-light' : ''}.png`,
            ),
          })
        }

        await page
          .getByRole('button', { name: '全部工具', exact: true })
          .evaluate((element) => element.scrollIntoView())

        await checkNavigationButton(page, '全部工具', 'arrow-left')

        await page
          .getByRole('button', { name: '全部工具', exact: true })
          .click()

        await checkToolActions(page, width, theme, height)

        assert.equal(
          await page
            .getByRole('switch', { name: '启用定时发送' })
            .getAttribute('aria-checked'),
          'true',
        )

        if (width === 1280) {
          await page
            .locator('.app-form-dialog-dismiss')
            .click({ position: { x: 10, y: 400 } })
        } else {
          await page.keyboard.press('Escape')
        }

        await page.getByRole('dialog').waitFor({ state: 'hidden' })

        if (width === 320) {
          await page.evaluate(() => window.setPluginDraft(undefined))

          await page.getByRole('button', { name: '打开工具抽屉' }).click()

          await page.getByText('请先选择项目目录').waitFor()

          await page.getByRole('switch', { name: '启用MCP 连接' }).click()

          await page
            .getByRole('button', { name: 'MCP 连接', exact: true })
            .click()

          await page.getByRole('dialog', { name: 'MCP 连接' }).waitFor()

          assert.equal(await page.evaluate(() => window.mcpStartRequests), 1)

          assert.deepEqual(
            await page.evaluate(() => window.pluginThreadProjects),
            [],
          )

          await page
            .getByRole('button', { name: '全部工具', exact: true })
            .click()

          await page.evaluate(() => window.setPluginDraft('p'))

          const pluginContext = page.locator('.plugin-context')

          await pluginContext.getByText('示例项目', { exact: true }).waitFor()

          await pluginContext.getByText('新会话', { exact: true }).waitFor()

          await page
            .getByRole('button', { name: 'MCP 连接', exact: true })
            .click()

          const application = page.getByRole('button', {
            name: new RegExp('接口工作台'),
          })
          const description = page.locator(
            '.plugin-card-content .plugin-card-text',
          )

          await application.waitFor()

          await pluginContext.getByText('测试会话', { exact: true }).waitFor()

          assert.deepEqual(await page.evaluate(() => window.mcpViewScope), {
            projectId: 'p',
            threadId: 'plugin-thread',
          })

          assert.deepEqual(
            await page.evaluate(() => window.pluginThreadProjects),
            ['p'],
          )

          assert.equal(await application.getAttribute('aria-expanded'), 'false')

          await application.press('Enter')

          assert.equal(await application.getAttribute('aria-expanded'), 'true')

          assert.equal(await description.textContent(), mcpDescription)

          assert.ok(
            await description.evaluate(
              (element) => element.scrollWidth <= element.clientWidth,
            ),
            '窄屏的长工具描述正常换行',
          )

          assert.deepEqual(
            await application.evaluate((element) => ({
              outline: getComputedStyle(element).outlineStyle,
              background: getComputedStyle(element).backgroundColor,
              title: getComputedStyle(
                element.querySelector('.plugin-card-title'),
              ).textDecorationLine,
            })),
            {
              outline: 'none',
              background: 'rgba(0, 0, 0, 0)',
              title: 'underline',
            },
          )

          await application.hover()

          assert.equal(
            await application.evaluate(
              (element) => getComputedStyle(element).backgroundColor,
            ),
            'rgba(0, 0, 0, 0)',
          )

          const heading = await application.evaluate((element) => {
            const title = element
              .querySelector('.plugin-card-title')
              .getBoundingClientRect()
            const status = element
              .querySelector('.plugin-muted')
              .getBoundingClientRect()
            const arrow = element
              .querySelector('.plugin-card-chevron')
              .getBoundingClientRect()
            const row = element.getBoundingClientRect()

            return {
              titleAligned: title.left === row.left,
              arrowAfterStatus: status.right < arrow.left,
              arrowAligned: arrow.right === row.right,
            }
          })

          assert.deepEqual(heading, {
            titleAligned: true,
            arrowAfterStatus: true,
            arrowAligned: true,
          })

          const search = page.locator('.plugin-form-inline')
          const searchLabel = await search
            .getByText('搜索工具', { exact: true })
            .boundingBox()
          const searchInput = await search.getByLabel('搜索工具').boundingBox()
          const searchButton = await search
            .getByRole('button', { name: '搜索', exact: true })
            .boundingBox()
          const serviceActions = page
            .locator('.plugin-card')
            .filter({ has: application })
            .locator(':scope > .plugin-actions')
          const tool = page.locator('.plugin-card-heading-actions')
          const toolStatus = await tool
            .getByText('已启用', { exact: true })
            .boundingBox()
          const toolToggle = await tool
            .getByRole('button', { name: '停用', exact: true })
            .boundingBox()
          const toolBounds = await tool.boundingBox()
          const toolTitle = await tool
            .getByText('read_api', { exact: true })
            .boundingBox()
          const serviceBounds = await application.boundingBox()

          assert.ok(searchLabel && searchInput && searchButton)

          assert.ok(
            searchLabel.x < searchInput.x &&
              searchInput.x + searchInput.width <= searchButton.x,
          )

          assert.ok(
            searchLabel.y >= searchInput.y &&
              searchLabel.y <= searchInput.y + searchInput.height,
          )

          assert.ok(
            searchButton.y >= searchInput.y &&
              searchButton.y <= searchInput.y + searchInput.height,
          )

          const actionBounds = await serviceActions.boundingBox()
          const lastAction = await serviceActions
            .getByRole('button')
            .last()
            .boundingBox()

          assert.ok(actionBounds && lastAction)

          assert.ok(
            Math.abs(
              lastAction.x +
                lastAction.width -
                actionBounds.x -
                actionBounds.width,
            ) <= 1,
            '服务操作组的最后一个按钮应贴齐右侧',
          )

          assert.ok(
            toolStatus &&
              toolToggle &&
              toolBounds &&
              toolTitle &&
              serviceBounds,
          )

          assert.ok(
            toolStatus.x < toolToggle.x &&
              Math.abs(
                toolToggle.x +
                  toolToggle.width -
                  toolBounds.x -
                  toolBounds.width,
              ) <= 1,
            JSON.stringify({
              toolBounds,
              toolStatus,
              toolToggle,
              width,
              theme,
            }),
          )

          assert.ok(
            toolStatus.y >= toolToggle.y &&
              toolStatus.y <= toolToggle.y + toolToggle.height,
          )

          assert.equal(searchLabel.x, serviceBounds.x)

          assert.equal(toolTitle.x, serviceBounds.x)

          const authorization = await tool
            .getByRole('button', { name: '允许助手只读调用', exact: true })
            .boundingBox()
          const toolText = await tool.locator('.plugin-card-text').boundingBox()

          assert.ok(authorization && toolText)

          assert.ok(authorization.y >= toolToggle.y + toolToggle.height)

          assert.ok(authorization.y + authorization.height <= toolText.y)

          if (theme === 'dark') {
            const directory = resolve(root, '.cache/plugin-drawer-tests')

            await mkdir(directory, { recursive: true })

            await page.screenshot({
              path: resolve(directory, 'mcp-tools-320.png'),
            })
          }

          await application.click()

          assert.equal(await description.count(), 0)

          await page.getByRole('button', { name: '修复设置' }).click()
          const packaging = page.getByRole('switch', {
            name: '打包',
            exact: true,
          })
          const publishing = page.getByRole('switch', {
            name: '发布',
            exact: true,
          })
          const combined = page.getByRole('switch', {
            name: '一键打包发布',
            exact: true,
          })
          const packageField = page.locator('.plugin-field').filter({
            has: page.getByText('打包命令', { exact: true }),
          })
          const releaseField = page.locator('.plugin-field').filter({
            has: page.getByText('发布命令', { exact: true }),
          })
          const combinedField = page.locator('.plugin-field').filter({
            has: page.getByText('一键打包发布命令', { exact: true }),
          })
          const combinedCommand = combinedField.locator('input')
          const packageCommand = packageField.locator('input')
          const releaseCommand = releaseField.locator('input')

          assert.equal(await packageCommand.count(), 0)

          assert.equal(await releaseCommand.count(), 0)

          await packaging.click()

          await packageCommand.fill('npm run bundle')

          assert.equal(await combinedCommand.count(), 0)

          await publishing.click()

          assert.equal(
            await releaseField.locator('.uni-input-placeholder').textContent(),
            '留空由 AI 查找',
          )

          assert.ok(await releaseCommand.isVisible())

          await combined.click()

          assert.equal(await packaging.getAttribute('aria-checked'), 'false')

          assert.equal(await publishing.getAttribute('aria-checked'), 'false')

          assert.equal(await packageCommand.count(), 0)

          assert.equal(await releaseCommand.count(), 0)

          await combinedCommand.fill('npm run bundle-and-publish')

          if (theme === 'dark') {
            await page.screenshot({
              animations: 'disabled',
              path: resolve(
                root,
                '.cache/plugin-drawer-tests/mcp-repair-commands-320.png',
              ),
            })
          }

          await packaging.click()

          assert.equal(await packageCommand.inputValue(), 'npm run bundle')

          assert.equal(await combinedCommand.count(), 0)

          assert.equal(await combined.getAttribute('aria-checked'), 'false')

          await combined.click()

          assert.equal(
            await combinedCommand.inputValue(),
            'npm run bundle-and-publish',
          )

          await page
            .getByRole('button', { name: '全部工具', exact: true })
            .click()

          await page
            .getByRole('button', { name: '定时发送', exact: true })
            .click()

          await page
            .getByRole('button', { name: '定时发送', exact: true })
            .waitFor()

          assert.deepEqual(
            await page.evaluate(() => window.schedulerViewScope),
            {
              projectId: 'p',
              threadId: 'plugin-thread',
            },
          )

          assert.deepEqual(
            await page.evaluate(() => window.pluginThreadProjects),
            ['p'],
          )

          await page.keyboard.press('Escape')

          await page.getByRole('dialog').waitFor({ state: 'hidden' })
        }

        assert.deepEqual(
          await page.locator('.test-composer').boundingBox(),
          composer,
        )

        if (width === 320 && theme === 'dark') {
          const incomplete = String.raw`\[\boxed{\frac{1}{2}}`
          const formula = page.locator('#formula-test')

          await page.evaluate(
            (source) => window.showFormula(source),
            incomplete,
          )

          assert.equal(await formula.locator('svg').count(), 0)

          await page.evaluate(
            (source) => window.showFormula(source),
            incomplete +
              String.raw`\]` +
              '\n\n' +
              String.raw`物理 \(F=\dv{p}{t}\)，化学 \(\ce{2H2 + O2 -> 2H2O}\)。` +
              '\n\n' +
              String.raw`\[\underbrace{` +
              'x+'.repeat(18) +
              String.raw`x}_{\text{many terms}}\]`,
          )

          assert.equal(
            await formula
              .locator('.message-math-block > svg, .message-math-inline > svg')
              .count(),
            4,
          )

          assert.ok((await formula.locator('svg path').count()) > 10)

          assert.equal(
            await formula
              .locator('.message-math-block')
              .last()
              .evaluate(
                (block) =>
                  block.scrollWidth > block.clientWidth &&
                  document.documentElement.scrollWidth === innerWidth,
              ),
            true,
          )

          await formula.screenshot({
            path: resolve(
              root,
              '.cache/plugin-drawer-tests/chat-formulas-320.png',
            ),
          })

          const pendingFormula = String.raw`正文保留。\n\n\[\frac{a}`.replace(
            new RegExp('\\\\n', 'g'),
            '\n',
          )

          await page.evaluate(
            (source) => window.showFormula(source, true),
            pendingFormula,
          )

          await formula.getByRole('status').getByText('正在生成公式…').waitFor()

          assert.match(await formula.innerText(), new RegExp('正文保留'))

          await page.evaluate(
            (source) => window.showFormula(source, true),
            pendingFormula + String.raw`{b}\]`,
          )

          await formula.locator('.message-math-block > svg').waitFor()

          assert.equal(await formula.getByRole('status').count(), 0)

          const flowchart = [
            '```mermaid',
            'flowchart TD',
            '    A([开始]) --> B[读取待渲染内容]',
            '    B --> C{识别内容类型}',
            '    C -->|数学或物理公式| D[解析 LaTeX]',
            '    C -->|化学反应式| E[解析化学式与反应箭头]',
            '    C -->|流程图| F[解析 Mermaid 节点和连线]',
            '    D --> G{解析成功？}',
            '    E --> G',
            '    F --> G',
            '    G -->|是| H[渲染公式或图形]',
            '    G -->|否| I[显示原文]',
            '    H --> J([完成])',
            '    I --> J',
            '    classDef success fill:#e5f3e9,stroke:#3d7850,color:#214b2f',
            '    class J success',
          ].join('\n')

          await page.evaluate(
            (source) => window.showFormula(source, true),
            flowchart,
          )

          await formula
            .getByRole('status')
            .getByText('正在生成流程图…')
            .waitFor()

          assert.equal(
            await formula.locator('pre[data-message-flowchart]').count(),
            0,
          )

          await page.evaluate(
            (source) => window.showFormula(source, true),
            flowchart +
              '\n```\n\n~~~mermaid\nflowchart TD\nA[未闭合 --> B\n~~~',
          )
          const diagram = formula.getByRole('img', { name: '流程图' })

          await diagram.waitFor()

          assert.ok(
            await diagram.evaluate(async (image) => {
              await image.decode()

              return image.naturalWidth > 0 && image.naturalHeight > 0
            }),
          )

          assert.equal(await formula.locator('pre:visible').count(), 1)

          assert.equal(
            await formula.getByRole('button', { name: '复制代码' }).count(),
            2,
          )

          const chartViewport = formula.locator('.markdown-flowchart')

          const inlineBounds = await diagram.boundingBox()

          assert.ok(inlineBounds.height <= 240)

          assert.ok(inlineBounds.width <= 480)

          assert.ok(
            await chartViewport.evaluate(
              (element) => element.getBoundingClientRect().right <= innerWidth,
            ),
          )

          const darkImage = await diagram.getAttribute('src')

          await chartViewport.focus()

          for (const [mode, background, nodeFill, textFill, linkStroke] of [
            ['dark', 'rgb(25, 25, 25)', '#242424', '#ddd', '#989898'],
            ['light', 'rgb(255, 255, 255)', '#f0f0f0', '#222222', '#676767'],
            ['dark', 'rgb(25, 25, 25)', '#242424', '#ddd', '#989898'],
          ]) {
            await page.evaluate((mode) => window.setFormulaTheme(mode), mode)

            await page.waitForFunction(
              ({ darkImage, mode }) => {
                const image = document.querySelector('.markdown-flowchart img')

                return (
                  image?.complete &&
                  (image.src === darkImage) === (mode === 'dark')
                )
              },
              { darkImage, mode },
            )

            assert.equal(await chartViewport.count(), 1)

            assert.deepEqual(
              await chartViewport.evaluate((element) => ({
                background: getComputedStyle(element).backgroundColor,
                focused: document.activeElement === element,
              })),
              { background, focused: true },
            )

            const svg = decodeURIComponent(await diagram.getAttribute('src'))

            assert.ok(svg.includes('fill:' + nodeFill))

            assert.ok(svg.includes('fill:' + textFill))

            assert.ok(svg.includes('stroke:' + linkStroke))

            assert.match(svg, new RegExp('fill:#e5f3e9'))

            await chartViewport.screenshot({
              path: resolve(
                root,
                '.cache/plugin-drawer-tests/chat-flowchart-320-' +
                  mode +
                  '.png',
              ),
            })
          }

          const expand = formula.getByRole('button', { name: '全屏预览流程图' })
          const copy = formula.getByRole('button', { name: '复制代码' }).first()

          assert.ok(
            (await expand.boundingBox()).x < (await copy.boundingBox()).x,
          )

          await expand.click()

          const preview = page.getByRole('dialog', { name: '流程图预览' })
          const zoomIn = preview.getByRole('button', { name: '放大流程图' })
          const zoomOut = preview.getByRole('button', { name: '缩小流程图' })
          const zoomReset = preview.getByRole('button', {
            name: '重置流程图缩放',
          })

          await preview.waitFor()

          const previewBounds = await preview.boundingBox()

          assert.equal(previewBounds.width, width)

          assert.equal(previewBounds.height, height)

          assert.ok(await zoomOut.isDisabled())

          await zoomIn.click()

          assert.equal(await zoomReset.innerText(), '125%')

          await zoomOut.click()

          assert.equal(await zoomReset.innerText(), '100%')

          const stage = preview.locator('.attachment-image-stage')
          const stageBounds = await stage.boundingBox()
          const image = preview.locator('.attachment-full-image')

          assert.ok((await image.boundingBox()).height > inlineBounds.height)

          await page.mouse.move(
            stageBounds.x + stageBounds.width / 2,
            stageBounds.y + stageBounds.height / 2,
          )

          await page.mouse.wheel(0, -450)

          await page.waitForFunction(
            () =>
              document
                .querySelector('.attachment-preview-scale')
                ?.textContent.trim() !== '100%',
          )

          const before = await image.evaluate(
            (element) => element.style.transform,
          )

          await page.mouse.down()

          await page.mouse.move(
            stageBounds.x + stageBounds.width / 2 + 48,
            stageBounds.y + stageBounds.height / 2 + 32,
          )

          await page.mouse.up()

          assert.notEqual(
            await image.evaluate((element) => element.style.transform),
            before,
          )

          await preview.screenshot({
            path: resolve(
              root,
              '.cache/plugin-drawer-tests/chat-flowchart-preview-320.png',
            ),
          })

          await zoomReset.click()

          assert.equal(await zoomReset.innerText(), '100%')

          await page.keyboard.press('Escape')

          await preview.waitFor({ state: 'hidden' })

          assert.equal(
            await expand.evaluate(
              (button) => document.activeElement === button,
            ),
            true,
          )

          await page.evaluate(
            (source) => window.showFormula(source),
            [
              '```mermaid',
              'flowchart LR',
              '    A[准备素材] --> B[处理结构与书写内容] --> C[生成多段预览] --> D[复查节点与连线] --> E[交付]',
              '```',
              ...Array.from({ length: 30 }, (_, index) => '\n段落 ' + index),
            ].join('\n'),
          )

          await chartViewport.waitFor()

          await formula.evaluate((element) => {
            element.scrollTop = 0
          })

          const dragBounds = await chartViewport.boundingBox()

          await page.mouse.move(dragBounds.x + 190, dragBounds.y + 75)

          await page.mouse.down()

          await page.mouse.move(dragBounds.x + 100, dragBounds.y + 43)

          await page.mouse.up()

          assert.equal(
            await chartViewport.evaluate((element) => element.scrollLeft),
            90,
          )

          assert.equal(
            await formula.evaluate((element) => element.scrollTop),
            32,
          )

          assert.equal(
            await chartViewport.evaluate(
              (element) => getComputedStyle(element).cursor,
            ),
            'grab',
          )
        }

        assert.deepEqual(errors, [])

        await page.close()
      }
    }
  },
)
