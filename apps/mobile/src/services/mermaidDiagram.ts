import { themeValue, type ThemeName } from './theme'

const diagrams = new Map<string, Promise<string>>()
let sequence = 0

/** 将 Mermaid 流程图转换为独立图片地址，语法错误时保留代码块。
 * @param source 已闭合代码围栏中的流程图源码。
 * @param theme 当前生效的界面主题。
 */
export function flowchartImage(
  source: string,
  theme: ThemeName,
): Promise<string> {
  if (
    source.length > 12000 ||
    new RegExp('(?:%%|@)\\s*\\{|!\\[').test(source)
  ) {
    return Promise.resolve('')
  }
  const key = theme + '\n' + source
  const cached = diagrams.get(key)

  if (cached) {
    return cached
  }
  const rendering = renderFlowchart(source, theme).catch(() => {
    if (diagrams.get(key) === rendering) {
      diagrams.delete(key)
    }

    return ''
  })

  diagrams.set(key, rendering)

  if (diagrams.size > 24) {
    diagrams.delete(diagrams.keys().next().value!)
  }

  return rendering
}

/** 按需加载 Mermaid，用纯 SVG 标签生成不可交互的流程图。
 * @param source 经过长度和配置指令检查的流程图源码。
 * @param theme 当前生效的界面主题。
 */
async function renderFlowchart(source: string, theme: ThemeName) {
  const { default: mermaid } = await import('mermaid')

  if (!sequence) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      htmlLabels: false,
      maxTextSize: 12000,
      maxEdges: 120,
      suppressErrorRendering: true,
      flowchart: { useMaxWidth: false },
    })
  }
  const id = 'coder-flowchart-' + ++sequence
  // 配色随单张图提交，避免并发渲染时修改 Mermaid 的全局主题。
  const config = {
    theme: 'base',
    themeVariables: {
      darkMode: theme === 'dark',
      background: themeValue(theme, '--surface-dialog'),
      mainBkg: themeValue(theme, '--surface-raised'),
      nodeBorder: themeValue(theme, '--neutral-77'),
      clusterBkg: themeValue(theme, '--surface-panel'),
      clusterBorder: themeValue(theme, '--neutral-77'),
      textColor: themeValue(theme, '--neutral-dd'),
      titleColor: themeValue(theme, '--neutral-dd'),
      lineColor: themeValue(theme, '--neutral-98'),
      arrowheadColor: themeValue(theme, '--neutral-98'),
      edgeLabelBackground: themeValue(theme, '--surface-dialog'),
    },
  }
  const diagram = '---\nconfig: ' + JSON.stringify(config) + '\n---\n' + source

  if (!(await mermaid.parse(diagram, { suppressErrors: true }))) {
    return ''
  }
  const { svg } = await mermaid.render(id, diagram)

  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
}
