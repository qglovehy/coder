import { resourceFileType } from '@coder/protocol/resources'

/** 识别网页与项目文件路径，拒绝执行协议并去掉源码定位行号。
 * @param target Markdown 链接保存的原始目标。
 */
export function resourceLink(target: string): {
  kind: 'web' | 'local'
  target: string
} {
  if (new RegExp('^https?:\\/\\/', 'i').test(target)) {
    return { kind: 'web', target: httpResource(target).url }
  }

  if (
    !target ||
    target.startsWith('#') ||
    (new RegExp('^[a-z][a-z0-9+.-]*:', 'i').test(target) &&
      !new RegExp('^[a-z]:[\\\\/]', 'i').test(target) &&
      !new RegExp('^file:\\/\\/', 'i').test(target))
  ) {
    throw new Error('暂不支持该链接类型')
  }
  let path: string

  try {
    path = (
      new RegExp('^file:\\/\\/', 'i').test(target)
        ? target
        : decodeURIComponent(target)
    ).replace(new RegExp(':\\d+(?::\\d+)?$'), '')
  } catch {
    throw new Error('文件链接编码无效')
  }

  return { kind: 'local', target: path }
}

/** 生成文件链接的悬浮提示，显示点击动作和完整路径。
 * @param target Markdown 中的链接。
 */
export function resourceTooltip(target: string) {
  try {
    const link = resourceLink(target)

    if (link.kind !== 'local') {
      return ''
    }
    const path = new RegExp('^file:\\/\\/', 'i').test(link.target)
      ? decodeURIComponent(link.target)
      : link.target
    const title = path.split(new RegExp('[/\\\\]')).pop() || ''
    const kind = resourceFileType(title).kind
    const preview = ['image', 'text', 'markdown', 'html'].includes(kind)

    return (
      (preview ? '预览文件，无法预览时打开目录' : '在电脑上打开目录') +
      '\n' +
      path
    )
  } catch {
    return ''
  }
}

/** 跨端解析绝对网页地址，不依赖 App 逻辑层的浏览器 URL 对象。
 * @param target 消息中的 HTTP(S) 地址。
 */
export function httpResource(target: string) {
  const match = new RegExp(
    '^https?:\\/\\/([^/?#\\s]+)(\\/[^?#\\s]*)?(?:\\?[^#\\s]*)?(?:#[^\\s]*)?$',
    'i',
  ).exec(target)

  if (
    !match ||
    match[1].includes('@') ||
    new RegExp('[\\\\%]').test(match[1]) ||
    target.includes('\\')
  ) {
    throw new Error('网页链接无效或包含登录凭据')
  }

  return { url: target, pathname: match[2] || '/' }
}
