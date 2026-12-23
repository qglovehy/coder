import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { compileScript, parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import { createRenderer, type Component } from 'vue'

export interface HostNode {
  type: string
  text: string
  props: Record<string, unknown>
  style: Record<string, string>
  children: HostNode[]
  parent: HostNode | null
}

/** 创建 Vue 组件测试使用的内存节点。
 * @param type 节点类型。
 * @param text 节点文本。
 */
export function node(type: string, text = ''): HostNode {
  return { type, text, props: {}, style: {}, children: [], parent: null }
}

/** 编译真实 Vue 组件，仅替换测试不涉及的平台或展示依赖。
 * @param path 单文件组件路径。
 * @param mocks 按组件导入路径提供的依赖替身。
 * @param globals 平台 API、计时器等测试运行环境。
 * @param platform 可选的 uni-app 条件编译平台。
 */
export function compileComponent(
  path: URL,
  mocks: Record<string, unknown> = {},
  globals: Record<string, unknown> = {},
  platform?: 'app' | 'h5',
): Component {
  let content = readFileSync(path, 'utf8')
  const parseOptions = {
    templateParseOptions: {
      isCustomElement: (tag: string) =>
        [
          'view',
          'text',
          'slider',
          'picker',
          'image',
          'scroll-view',
          'swiper',
          'swiper-item',
          'rich-text',
        ].includes(tag),
    },
  }
  let { descriptor } = parse(content, parseOptions)

  if (platform) {
    const require = createRequire(path)
    const {
      initPreContext,
      preJs,
      preHtml,
    } = require('@dcloudio/uni-cli-shared/dist/preprocess')

    initPreContext(platform)

    if (descriptor.scriptSetup) {
      content = content.replace(descriptor.scriptSetup.content, () =>
        preJs(descriptor.scriptSetup!.content, path.pathname),
      )
    }

    if (descriptor.template) {
      content = content.replace(descriptor.template.content, () =>
        preHtml(descriptor.template!.content, path.pathname),
      )
    }

    descriptor = parse(content, parseOptions).descriptor
  }

  // 纯模板组件也走同一套内联模板编译流程。
  if (descriptor.template && !descriptor.script && !descriptor.scriptSetup) {
    descriptor = parse(
      content + '\n<script setup>/* template only */</script>',
      parseOptions,
    ).descriptor
  }

  const source = compileScript(descriptor, {
    id: 'component-test',
    inlineTemplate: true,
    templateOptions: {
      compilerOptions: {
        isCustomElement: (tag) =>
          [
            'view',
            'text',
            'slider',
            'picker',
            'image',
            'scroll-view',
            'swiper',
            'swiper-item',
            'rich-text',
          ].includes(tag),
      },
    },
  }).content.replaceAll('import.meta.env.VITE_CODER_RELEASE', '"0"')
  const javascript = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  const result = { exports: {} as { default: Component } }
  const originalRequire = createRequire(path)

  /** 将别名和相对路径统一为文件路径，让组件替身匹配同一个模块。
   * @param id 编译结果中的导入路径或测试替身路径。
   */
  function resolveImport(id: string): string {
    if (id.startsWith('@coder/mixed-answer/')) {
      return originalRequire.resolve(id)
    }

    if (id.startsWith('@/')) {
      return fileURLToPath(new URL('../../src/' + id.slice(2), import.meta.url))
    }

    if (id.startsWith('.')) {
      return fileURLToPath(new URL(id, path))
    }

    return id
  }
  const resolvedMocks = new Map(
    Object.entries(mocks).map(([id, mock]) => [resolveImport(id), mock]),
  )

  new Script(javascript).runInNewContext({
    require: (id: string) => {
      const resolvedId = resolveImport(id)

      if (resolvedMocks.has(resolvedId)) {
        const mock = resolvedMocks.get(resolvedId)

        return id.endsWith('.vue') ? { __esModule: true, default: mock } : mock
      }

      if (id === 'vue') {
        return createRequire(import.meta.url)('vue')
      }

      if (resolvedId.startsWith('mp-html/') && resolvedId.endsWith('.vue')) {
        return { __esModule: true, default: { render: () => null } }
      }

      // 和 Vite 一样把 SVG 当作资源导入，避免 Node 将 SVG 当成脚本执行。
      if (id.endsWith('.svg?raw')) {
        return { __esModule: true, default: readFileSync(resolvedId, 'utf8') }
      }

      if (resolvedId.endsWith('.svg')) {
        return { __esModule: true, default: pathToFileURL(resolvedId).href }
      }

      if (resolvedId.endsWith('.vue')) {
        return {
          __esModule: true,
          default: compileComponent(
            pathToFileURL(resolvedId),
            {},
            globals,
            platform,
          ),
        }
      }

      return originalRequire(resolvedId)
    },
    exports: result.exports,
    module: result,
    Set,
    clearTimeout,
    setTimeout,
    ...globals,
  })

  return result.exports.default
}

/** 使用 Vue 原始渲染器运行真实模板和事件处理器。
 * @param createElement 可选的节点工厂，用于模拟浏览器尺寸和滚动属性。
 */
export function renderer(createElement: (type: string) => HostNode = node) {
  return createRenderer<HostNode, HostNode>({
    createElement,
    createText: (text) => node('#text', text),
    createComment: (text) => node('#comment', text),
    setText: (element, text) => {
      element.text = text
    },
    setElementText: (element, text) => {
      element.text = text

      element.children = []
    },
    patchProp: (element, key, _previous, next) => {
      element.props[key] = next
    },
    parentNode: (element) => element.parent,
    nextSibling: (element) => {
      const siblings = element.parent?.children || []

      return siblings[siblings.indexOf(element) + 1] || null
    },
    insert: (element, parent, anchor) => {
      if (element.parent) {
        const siblings = element.parent.children

        siblings.splice(siblings.indexOf(element), 1)
      }

      element.parent = parent
      const index = anchor ? parent.children.indexOf(anchor) : -1

      parent.children.splice(
        index < 0 ? parent.children.length : index,
        0,
        element,
      )
    },
    remove: (element) => {
      if (element.parent) {
        const siblings = element.parent.children

        siblings.splice(siblings.indexOf(element), 1)

        element.parent = null
      }
    },
  })
}

/** 查找渲染树中指定类型或满足属性条件的节点。
 * @param root 当前渲染节点。
 * @param match 节点类型或筛选函数。
 */
export function find(
  root: HostNode,
  match: string | ((node: HostNode) => boolean),
): HostNode | undefined {
  if (typeof match === 'string' ? root.type === match : match(root)) {
    return root
  }

  for (const child of root.children) {
    const found = find(child, match)

    if (found) {
      return found
    }
  }

  return undefined
}
