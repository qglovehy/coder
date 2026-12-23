import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { parse as parseVue } from '@vue/compiler-sfc'
import { NodeTypes, type ElementNode } from '@vue/compiler-core'

const path = new URL('../src/pages/workspace/index.vue', import.meta.url)
const require = createRequire(path)
const {
  initPreContext,
  preHtml,
  preJs,
} = require('@dcloudio/uni-cli-shared/dist/preprocess')
const {
  parse,
  compileTemplate,
} = require('@dcloudio/uni-cli-shared/lib/@vue/compiler-sfc/dist/compiler-sfc.cjs.js')

test('App 工作区直接导入页面，网页和小程序按需加载', () => {
  const { descriptor } = parseVue(readFileSync(path, 'utf8'))
  const pages = [
    'AssistantPage',
    'AssistantSettings',
    'KnowledgeCitationDialog',
    'PersonalKnowledgePage',
    'SkillEditorDialog',
    'UserSettingsPanel',
    'WebPageReader',
  ]

  for (const platform of ['app', 'h5', 'mp-weixin']) {
    initPreContext(platform)
    const script = preJs(descriptor.scriptSetup!.content, fileURLToPath(path))

    for (const page of pages) {
      const direct = new RegExp(`from ['"][^'"\\n]+/${page}\\.vue['"]`)
      const lazy = new RegExp(`import\\(['"][^'"\\n]+/${page}\\.vue['"]\\)`)

      assert.match(
        script,
        platform === 'app' ? direct : lazy,
        `${platform}: ${page}`,
      )

      assert.doesNotMatch(
        script,
        platform === 'app' ? lazy : direct,
        `${platform}: ${page}`,
      )
    }
  }
})

test('基础模式保留左上角接入切换，全能模式独立提供接入面板', () => {
  const { descriptor } = parseVue(readFileSync(path, 'utf8'))
  const elements: ElementNode[] = []

  /** 收集模板内组件并保留其实际指令。
   * @param node 当前 Vue 模板节点。
   */
  function visit(node: NonNullable<typeof descriptor.template>['ast']) {
    if (!node) {
      return
    }

    if (node.type === NodeTypes.ELEMENT) {
      elements.push(node as ElementNode)
    }

    if ('children' in node) {
      for (const child of node.children) {
        visit(child as typeof node)
      }
    }
  }

  visit(descriptor.template!.ast)
  const switchers = elements.filter((node) => node.tag === 'CliSwitcher')

  assert.equal(switchers.length, 1, '接入切换仅有左上角一个入口')
  const condition = switchers[0].props.find(
    (prop) => prop.type === NodeTypes.DIRECTIVE && prop.name === 'if',
  )

  assert.ok(condition && condition.type === NodeTypes.DIRECTIVE)

  assert.doesNotMatch(
    condition.exp?.loc.source || '',
    new RegExp('unifiedWorkspace|authentication'),
  )
  const composer = elements.find((node) => node.tag === 'ComposerBar')!

  assert.ok(
    composer.props.some(
      (prop) =>
        prop.type === NodeTypes.DIRECTIVE &&
        prop.arg?.loc.source === 'model-catalog',
    ),
  )

  assert.equal(
    composer.children.some(
      (child) =>
        child.type === NodeTypes.ELEMENT &&
        child.props.some(
          (prop) =>
            prop.type === NodeTypes.DIRECTIVE &&
            prop.name === 'slot' &&
            prop.arg?.loc.source !== 'directory',
        ),
    ),
    false,
    '输入框不再插入接入菜单',
  )

  assert.ok(elements.some((node) => node.tag === 'OmniDock'))
})

test('顶部设置保持最右侧，工作区保留内存与会话提示词右栏', () => {
  const { descriptor } = parseVue(readFileSync(path, 'utf8'))
  const elements: { node: ElementNode; parent?: ElementNode }[] = []

  /** 记录工作区工具和边栏的布局父子关系。
   * @param current 当前模板节点。
   * @param parent 当前元素的直接父节点。
   */
  function visit(
    current: NonNullable<typeof descriptor.template>['ast'],
    parent?: ElementNode,
  ) {
    if (!current) {
      return
    }

    if (current.type === NodeTypes.ELEMENT) {
      elements.push({ node: current as ElementNode, parent })

      parent = current as ElementNode
    }

    if ('children' in current) {
      for (const child of current.children) {
        visit(child as typeof current, parent)
      }
    }
  }

  visit(descriptor.template!.ast)
  const actions = elements.find(({ node }) =>
    node.props.some(
      (prop) =>
        prop.type === NodeTypes.ATTRIBUTE &&
        prop.name === 'class' &&
        prop.value?.content === 'header-actions',
    ),
  )!.node
  const children = actions.children.filter(
    (node): node is ElementNode => node.type === NodeTypes.ELEMENT,
  )
  const tools = children
    .at(-1)!
    .children.filter(
      (node): node is ElementNode => node.type === NodeTypes.ELEMENT,
    )

  assert.equal(tools.length, 2)

  assert.equal(
    elements.some(({ node }) => node.tag === 'BrowserPanel'),
    false,
  )

  const settings = tools.at(-1)!

  assert.ok(
    settings.props.some(
      (prop) =>
        prop.type === NodeTypes.ATTRIBUTE &&
        prop.name === 'class' &&
        prop.value?.content.includes('settings-trigger'),
    ),
  )

  assert.ok(
    settings.props.some(
      (prop) =>
        prop.type === NodeTypes.DIRECTIVE &&
        prop.name === 'on' &&
        prop.arg?.loc.source === 'click' &&
        prop.exp?.loc.source === 'toggleSettings',
    ),
  )

  const main = elements.find(({ node }) =>
    node.props.some(
      (prop) =>
        prop.type === NodeTypes.ATTRIBUTE &&
        prop.name === 'class' &&
        prop.value?.content === 'workspace-main',
    ),
  )!

  const rightPanel = elements.find(
    ({ node }) => node.tag === 'WorkspaceRightPanel',
  )!

  const anchor = rightPanel.parent!

  assert.equal(elements.find(({ node }) => node === anchor)?.parent, main.node)

  assert.ok(
    anchor.props.some(
      (prop) =>
        prop.type === NodeTypes.ATTRIBUTE &&
        prop.name === 'class' &&
        prop.value?.content === 'workspace-right-anchor',
    ),
  )

  assert.ok(
    anchor.props.some(
      (prop) =>
        prop.type === NodeTypes.DIRECTIVE &&
        prop.name === 'if' &&
        prop.exp?.loc.source.includes("mode === 'expanded'"),
    ),
  )

  assert.ok(
    rightPanel.node.props.some(
      (prop) =>
        prop.type === NodeTypes.DIRECTIVE &&
        prop.name === 'on' &&
        prop.arg?.loc.source === 'select-prompt' &&
        prop.exp?.loc.source === 'selectSessionPrompt',
    ),
  )
})

test('右上角加号按平台选择系统目录或项目弹窗，离线时显示连接入口', () => {
  const { descriptor } = parseVue(readFileSync(path, 'utf8'))
  const buttons: ElementNode[] = []

  /** 查找带项目会话提示的真实入口。
   * @param current 当前模板节点。
   */
  function visit(current: NonNullable<typeof descriptor.template>['ast']) {
    if (!current) {
      return
    }

    if (current.type === NodeTypes.ELEMENT && current.tag === 'button') {
      buttons.push(current as ElementNode)
    }

    if ('children' in current) {
      for (const child of current.children) {
        visit(child as typeof current)
      }
    }
  }

  visit(descriptor.template!.ast)
  const button = buttons.find((entry) =>
    entry.props.some(
      (prop) =>
        prop.type === NodeTypes.ATTRIBUTE &&
        prop.name === 'data-tooltip' &&
        prop.value?.content === '新建项目会话',
    ),
  )!
  const click = button.props.find(
    (prop) =>
      prop.type === NodeTypes.DIRECTIVE &&
      prop.name === 'on' &&
      prop.arg?.loc.source === 'click',
  )!

  assert.equal(
    click.type === NodeTypes.DIRECTIVE && click.exp?.loc.source.trim(),
    'openProjectSession',
  )
})

for (const platform of ['h5', 'app', 'mp-weixin']) {
  test(`${platform} 工作区完整模板通过 uni-app 实际模板编译，接入菜单事件没有多语句解析错误`, () => {
    initPreContext(platform)
    const filename = fileURLToPath(path)
    const source = preHtml(readFileSync(path, 'utf8'), filename)
    const { descriptor, errors } = parse(source, { filename })

    assert.deepEqual(errors, [])
    const result = compileTemplate({
      filename,
      source: descriptor.template.content,
      id: 'workspace-template-regression',
      compilerOptions: { expressionPlugins: ['typescript'] },
    })

    assert.deepEqual(
      result.errors.map((error: Error) => error.message || String(error)),
      [],
    )
  })
}
