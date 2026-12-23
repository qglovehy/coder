import { mathjax } from 'mathjax-full/js/mathjax.js'
import { TeX } from 'mathjax-full/js/input/tex.js'
import { SVG } from 'mathjax-full/js/output/svg.js'
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js'
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js'
import 'mathjax-full/js/input/tex/ams/AmsConfiguration.js'
import 'mathjax-full/js/input/tex/physics/PhysicsConfiguration.js'
import 'mathjax-full/js/input/tex/mhchem/MhchemConfiguration.js'

const adaptor = liteAdaptor()
const formulaLimit = 4096
const cache = new Map<string, string>()
let document: ReturnType<typeof mathjax.document> | undefined

/** 将完整 TeX 公式转换成自包含 SVG，复用流式更新中已生成的公式。
 * @param source 已提取的公式正文。
 * @param display 是否按独立公式排版。
 */
export function formulaSvg(source: string, display: boolean) {
  if (source.length > formulaLimit) {
    return ''
  }
  const key = Number(display) + source
  const cached = cache.get(key)

  if (cached !== undefined) {
    return cached
  }

  if (!document) {
    RegisterHTMLHandler(adaptor)

    document = mathjax.document('', {
      InputJax: new TeX({
        packages: ['base', 'ams', 'physics', 'mhchem'],
        maxBuffer: formulaLimit,
        maxMacros: 1000,
      }),
      OutputJax: new SVG({ fontCache: 'none' }),
    })
  }
  let svg = ''

  try {
    const result = document.convert(source, { display })
    const node = adaptor.tags(result, 'svg')[0]

    if (node) {
      // 原生富文本将 SVG 转成图片，并把 SVG 的样式带到图片节点。
      adaptor.setStyle(node, 'width', adaptor.getAttribute(node, 'width'))

      adaptor.setStyle(node, 'height', adaptor.getAttribute(node, 'height'))

      const output = adaptor.outerHTML(node)

      if (!output.includes('data-mml-node="merror"')) {
        svg = output
      }
    }
  } catch {
    // 正在编辑或不支持的公式以可读原文作为回退。
  }

  if (svg.length <= 100000) {
    cache.set(key, svg)

    if (cache.size > 32) {
      cache.delete(cache.keys().next().value!)
    }
  }

  return svg
}
