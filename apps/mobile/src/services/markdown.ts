import MarkdownIt from 'markdown-it'
import { installMarkdownColor, styleMarkdownColors } from './markdownColor'
import { installMarkdownMath } from './markdownMath'
import { themeValue, type ThemeName } from './theme'
import { resourceTooltip } from './resourceTarget'
import { findDocumentEmphasis } from './documentEmphasis'
import {
  richTextImage,
  richTextImageTitle,
  type RichTextImage,
} from '../components/richTextEditor'
// #ifdef H5
import DOMPurify from 'dompurify'
// #endif

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true })
const webAddress = new RegExp('^https?://', 'i')
const explicitLinkSyntax = new RegExp('[\\[<&\\\\]')

/** Parse CJK emphasis used by older knowledge documents in inline text only. */
markdown.inline.ruler.before(
  'emphasis',
  'document_emphasis',
  (state, silent) => {
    if (!state.env.documentEmphasis || !'*_'.includes(state.src[state.pos])) {
      return false
    }
    const match = findDocumentEmphasis(
      state.src.slice(state.pos, state.posMax),
      true,
    )

    if (!match) {
      return false
    }

    if (!silent) {
      if (match.width > 1) {
        state.push('strong_open', 'strong', 1)
      }

      if (match.width % 2) {
        state.push('em_open', 'em', 1)
      }

      const tokens: typeof state.tokens = []

      state.md.inline.parse(match.content, state.md, state.env, tokens)

      for (const token of tokens) {
        const child = state.push(token.type, token.tag, token.nesting)

        Object.assign(child, token, { level: child.level })
      }

      if (match.width % 2) {
        state.push('em_close', 'em', -1)
      }

      if (match.width > 1) {
        state.push('strong_close', 'strong', -1)
      }

      state.pending += match.space
    }

    state.pos += match.raw.length

    return true
  },
)

const renderImage = markdown.renderer.rules.image!

/** 图片段落在阅读区并排显示，正文段落仍单独占一行。 */
markdown.renderer.rules.paragraph_open = (
  tokens,
  index,
  options,
  environment,
  renderer,
) => {
  const children = tokens[index + 1]?.children

  if (
    environment.previewImages &&
    children?.some(({ type }) => type === 'image') &&
    children.every(
      ({ type, content }) =>
        type === 'image' || (type === 'text' && !content.trim()),
    )
  ) {
    tokens[index].attrJoin('class', 'rich-text-image-row')

    // #ifndef H5
    tokens[index].attrSet(
      'style',
      'display:inline-block;max-width:100%;margin:4px 0;vertical-align:top',
    )

    for (const image of children.filter(({ type }) => type === 'image')) {
      const { width } = richTextImageTitle(image.attrGet('title') ?? '')

      image.attrSet(
        'style',
        'display:inline-block;margin-right:8px;vertical-align:top;' +
          (width
            ? 'max-width:calc(100% - 8px)'
            : 'max-width:min(360px, calc(100% - 8px));max-height:240px'),
      )
    }
    // #endif
  }

  return renderer.renderToken(tokens, index, options)
}

/** Render registered document images and permitted remote images inline. */
markdown.renderer.rules.image = (
  tokens,
  index,
  options,
  environment,
  renderer,
) => {
  const token = tokens[index]
  const source = token.attrGet('src') || ''
  const isWebSource = webAddress.test(source)
  const image = richTextImage(environment.images, source)
  const localSource = image?.src || ''
  let registered = new RegExp('^(?:blob:|data:image/)', 'i').test(localSource)

  // #ifndef H5
  registered ||= new RegExp('^(?:file:|/|_(?:doc|downloads|www|documents)/)', 'i').test(localSource)
  // #endif

  if (
    !registered &&
    (!environment.remoteImages ||
      !new RegExp('^https:\\/\\/', 'i').test(source) ||
      environment.failedImageUrls?.has(source))
  ) {
    const label = markdown.utils.escapeHtml(
      renderer.renderInlineAsText(token.children ?? [], options, environment) ||
        '图片',
    )

    return isWebSource && token.level === 0
      ? '<a href="' + markdown.utils.escapeHtml(source) + '">' + label + '</a>'
      : label
  }

  if (registered) {
    token.attrSet('src', localSource)

    token.attrSet('class', 'markdown-document-image')

    // #ifdef H5
    if (localSource.startsWith('blob:')) {
      token.attrs?.splice(token.attrIndex('src'), 1)

      token.attrSet('data-markdown-blob-src', localSource)
    }
    // #endif
  } else {
    token.attrSet('class', 'markdown-remote-image')

    token.attrSet('loading', 'lazy')

    token.attrSet('referrerpolicy', 'no-referrer')
  }

  if (environment.previewImages) {
    const { title, width } = richTextImageTitle(token.attrGet('title') ?? '')

    if (width) {
      token.attrSet('width', String(width))

      token.attrSet('title', title)
    }

    if (token.level === 0) {
      token.attrSet('tabindex', '0')

      token.attrSet('role', 'button')
    }
  }

  return renderImage(tokens, index, options, environment, renderer)
}

installMarkdownColor(markdown)

installMarkdownMath(markdown)

/** Keep unordered lists accessible when their default markers are hidden. */
markdown.renderer.rules.bullet_list_open = (
  tokens,
  index,
  options,
  _environment,
  renderer,
) => {
  tokens[index].attrSet('role', 'list')

  return renderer.renderToken(tokens, index, options)
}

/** Apply theme styles to unordered rows in native rich text. */
markdown.renderer.rules.list_item_open = (
  tokens,
  index,
  options,
  environment,
  renderer,
) => {
  const token = tokens[index]

  if (
    environment.unorderedItemStyle &&
    ['-', '+', '*'].includes(token.markup)
  ) {
    const style = environment.unorderedItemStyle

    token.attrSet(
      'style',
      typeof style === 'function' ? style(token.level > 1) : style,
    )
  }

  return renderer.renderToken(tokens, index, options)
}

const renderFence = markdown.renderer.rules.fence!

markdown.renderer.rules.fence = (
  tokens,
  index,
  options,
  environment,
  renderer,
) => {
  const html = renderFence(tokens, index, options, environment, renderer)
  const token = tokens[index]
  const language = token.info
    .trim()
    .split(new RegExp('\\s+'), 1)[0]
    .toLowerCase()
  const source = token.content
    .replace(new RegExp('^(?:\\s*%%[^\\r\\n]*\\n)*'), '')
    .trimStart()
  const flowchart = new RegExp(
    '^(?:flowchart|graph)[ \\t]+(?:TD|TB|BT|LR|RL)\\b',
  ).test(source)

  if (
    !token.map ||
    !['mermaid', '', 'text', 'plaintext'].includes(language) ||
    (language !== 'mermaid' && !flowchart)
  ) {
    return html
  }
  const lineCount =
    token.content.split('\n').length - Number(token.content.endsWith('\n'))
  const closed = token.map[1] - token.map[0] === lineCount + 2

  if (!closed) {
    return environment.streaming && language === 'mermaid'
      ? '<div class="message-render-pending" role="status">正在生成流程图…</div>'
      : html
  }

  if (!flowchart) {
    return html
  }

  const chartIndex = environment.flowcharts?.length ?? ''

  environment.flowcharts?.push(token.content)

  return html.replace(
    '<pre>',
    '<pre data-message-flowchart="' + chartIndex + '">',
  )
}

const fileCitation = new RegExp(
  ':codex-file-citation\\{[ \\t]*([a-z_][a-z0-9_]*="[^"\\r\\n]*"(?:[ \\t]+[a-z_][a-z0-9_]*="[^"\\r\\n]*")*)[ \\t]*\\}',
  'y',
)

// 使用 Markdown 内联规则，代码块和行内代码会照常保留引用原文。
markdown.inline.ruler.before('link', 'codex_file_citation', (state, silent) => {
  if (
    state.src[state.pos] !== ':' ||
    ('linkLevel' in state && state.linkLevel)
  ) {
    return false
  }

  fileCitation.lastIndex = state.pos
  const match = fileCitation.exec(state.src)
  const end = fileCitation.lastIndex

  if (!match || end > state.posMax) {
    return false
  }

  const paths = [
    ...match[1].matchAll(new RegExp('([a-z_][a-z0-9_]*)="([^"]*)"', 'g')),
  ].filter((attribute) => attribute[1] === 'path')
  const path = paths[0]?.[2] || ''
  const name = path.split(new RegExp('[/\\\\]')).pop()

  if (
    paths.length !== 1 ||
    !new RegExp('^(?:[a-z]:[/\\\\]|\\/|\\\\\\\\)', 'i').test(path) ||
    !name
  ) {
    return false
  }

  if (!silent) {
    let target: string

    try {
      target = encodeURIComponent(path)
    } catch {
      return false
    }

    state.push('link_open', 'a', 1).attrSet('href', target)

    state.push('text', '', 0).content = name

    state.push('link_close', 'a', -1)
  }

  state.pos = end

  return true
})

const validateLink = markdown.validateLink

/** 允许文件链接进入业务分流，渲染器会将其替换为内部占位协议。
 * @param target Markdown 中的链接目标。
 */
markdown.validateLink = (target) =>
  new RegExp('^file:\\/\\/', 'i').test(target) || validateLink(target)

const defaultLink = markdown.renderer.rules.link_open

/** 把本机文件链接交给业务处理，禁止富文本组件自动跳转 App 路由。
 * @param tokens Markdown 解析得到的 token 列表。
 * @param index 当前链接开始 token 的位置。
 * @param options Markdown 渲染选项。
 * @param environment 当前渲染上下文。
 * @param renderer Markdown 默认渲染器。
 */
markdown.renderer.rules.link_open = (
  tokens,
  index,
  options,
  environment,
  renderer,
) => {
  const token = tokens[index]
  const href = token.attrGet('href') || ''
  const titleIndex = token.attrIndex('title')

  if (titleIndex >= 0 && token.attrs) {
    token.attrs[titleIndex][0] = 'data-tooltip'
  }

  if (!webAddress.test(href)) {
    token.attrSet('data-link-target', href)
    const tooltip = resourceTooltip(href)

    if (tooltip) {
      token.attrSet(
        'data-tooltip',
        [token.attrGet('data-tooltip'), tooltip].filter(Boolean).join('\n'),
      )
    }

    // 保留 H5 清理器允许的 href，使文件链接可以通过键盘聚焦和打开。
    token.attrSet('href', '#codex-file')
  }

  return defaultLink
    ? defaultLink(tokens, index, options, environment, renderer)
    : renderer.renderToken(tokens, index, options)
}

/** 从消息提取网页链接，供用户选择电脑读取正文。
 * @param source 消息 Markdown 正文。
 */
export function markdownWebLinks(source: string): string[] {
  // 显式 Markdown 链接、实体和转义仍交给解析器处理。
  if (!explicitLinkSyntax.test(source) && !markdown.linkify.pretest(source)) {
    return []
  }
  const links = new Set<string>()

  for (const token of markdown.parse(source, {})) {
    for (const child of token.children || []) {
      if (child.type !== 'link_open') {
        continue
      }
      const href = child.attrGet('href') || ''

      if (webAddress.test(href)) {
        links.add(href)

        if (links.size === 20) {
          return [...links]
        }
      }
    }
  }

  return [...links]
}

/**
 * 渲染 AI 回复并清理潜在不安全内容。
 * @param source Codex 返回的 Markdown 文本。
 * @param mathColor 原生富文本公式图片使用的主题颜色。
 * @param options 流式状态及用于 App 视图层的流程图收集容器。
 */
export function renderMarkdown(
  source: string,
  mathColor?: string,
  options: {
    streaming?: boolean
    flowcharts?: string[]
    remoteImages?: boolean
    images?: Readonly<Record<string, RichTextImage>>
    previewImages?: boolean
    failedImageUrls?: ReadonlySet<string>
    unorderedItemStyle?: string | ((nested: boolean) => string)
    documentEmphasis?: boolean
  } = {},
) {
  const html = markdown.render(source, { mathColor, ...options })
  let sanitized = sanitizeRichHtml(html, options.remoteImages || Boolean(options.images))

  // #ifdef H5
  if (options.images) {
    // Only the renderer can add this attribute, after looking up a registered image.
    sanitized = sanitized.replace(
      new RegExp('(<img\\b[^>]*\\s)data-markdown-blob-src=("blob:[^"]+")', 'gi'),
      '$1src=$2',
    )
  }
  // #endif

  return styleMarkdownColors(sanitized)
}

/** 在 App 富文本中插入视图层生成的流程图，并保留后续代码复制入口。
 * @param html 当前消息的 Markdown 渲染结果。
 * @param images 按代码块顺序排列的流程图图片。
 * @param theme 当前生效的界面主题。
 */
export function withNativeFlowchartImages(
  html: string,
  images: string[],
  theme: ThemeName,
) {
  const background = themeValue(theme, '--surface-dialog')

  return html.replace(
    new RegExp(
      '<pre data-message-flowchart="(\\d+)">([\\s\\S]*?)<\\/pre>',
      'g',
    ),
    (block, index: string, code: string) => {
      const image = images[Number(index)]

      if (!image?.startsWith('data:image/svg+xml;charset=utf-8,')) {
        return block
      }

      return (
        '<div style="padding:12px;border-radius:var(--radius-10);background:' +
        background +
        '">' +
        '<img alt="流程图" style="display:block;width:100%;max-width:480px;height:240px;margin:0 auto;object-fit:contain" src="' +
        markdown.utils.escapeHtml(image) +
        '" /></div><a data-flowchart-preview="' +
        index +
        '">全屏预览</a>　<a data-code-copy="' +
        nativeCodePayload(code) +
        '">复制流程图源码</a>'
      )
    },
  )
}

/** 清理网页或 Markdown 生成的 HTML，保留现有富文本安全边界。
 * @param html 待展示的富文本。
 * @param allowImages 是否保留可展示的图片。
 */
export function sanitizeRichHtml(html: string, allowImages = false) {
  // #ifdef H5
  return DOMPurify.sanitize(html, {
    ADD_ATTR: allowImages ? ['referrerpolicy'] : [],
    FORBID_TAGS: [
      ...(allowImages ? [] : ['img']),
      'video',
      'audio',
      'iframe',
      'style',
      'form',
      'input',
      'button',
      'textarea',
      'select',
      'option',
    ],
    FORBID_ATTR: ['style'],
  })

  // #endif
  // #ifndef H5
  return html
  // #endif
}

/** 为已清理的块级代码添加复制入口，代码正文和嵌套的列表结构保持原样。
 * @param html 已清理的富文本，代码内的 HTML 标签已经转义。
 */
export function withCodeCopyActions(html: string) {
  return html.replace(
    new RegExp('<pre\\b[^>]*>[\\s\\S]*?<\\/pre>', 'gi'),
    (block) =>
      '<div class="markdown-code-block">' +
      '<button type="button" class="markdown-code-copy" aria-label="复制代码" data-tooltip="复制代码">' +
      '<span class="markdown-code-copy-icon" aria-hidden="true"></span></button>' +
      block +
      '</div>',
  )
}

/** 为原生富文本的代码块添加固定在右上角的 SVG 复制入口。
 * @param html 渲染后的正文，代码内的标签已经转义。
 * @param color 当前主题的图标颜色。
 * @param background 当前主题的代码块背景。
 */
export function withNativeCodeCopyActions(
  html: string,
  color: string,
  background: string,
) {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="' +
    color +
    '" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3"/></svg>'
  const icon = 'data:image/svg+xml,' + encodeURIComponent(svg)

  return html.replace(
    new RegExp('<pre\\b[^>]*>[\\s\\S]*?<\\/pre>', 'gi'),
    (block) => {
      return (
        '<div style="position:relative">' +
        '<a data-code-copy="' +
        nativeCodePayload(block) +
        '" title="复制代码" style="position:absolute;top:8px;right:8px;z-index:1;display:flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:var(--radius-6);background:' +
        background +
        '"><img src="' +
        icon +
        '" original-src="' +
        icon +
        '" style="width:16px;height:16px" /></a>' +
        block +
        '</div>'
      )
    },
  )
}

/** 从已转义的代码块生成原生富文本复制数据。
 * @param html Markdown 渲染的代码标签和正文。
 */
function nativeCodePayload(html: string) {
  const code = html
    .replace(new RegExp('<br\\s*\\/?>', 'gi'), '\n')
    .replace(new RegExp('<[^>]*>', 'g'), '')
    .replace(
      new RegExp('&(?:#x[\\da-f]+|#\\d+|[a-z][\\da-z]*);', 'gi'),
      (entity) => markdown.utils.unescapeAll(entity),
    )

  // JSON 保留单独的代理码元，避免 URI 编码遇到不完整流式字符时抛错。
  return encodeURIComponent(JSON.stringify(code))
}
