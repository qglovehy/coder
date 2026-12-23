import { execFile } from 'node:child_process'
import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { promisify } from 'node:util'
import { load } from 'cheerio'
import { Agent, ProxyAgent, fetch, type Dispatcher } from 'undici'
import type { RemoteWebPage } from '@coder/protocol/remote'

const execute = promisify(execFile)
const maximumBytes = 4 * 1024 * 1024
const maximumText = 60000
const blocked = new BlockList()

export class WebPageEmptyContentError extends Error {}

for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(address, prefix, 'ipv4')
}

/** 判断地址是否可用于公网网页访问。
 * @param address DNS 返回或网址中直接填写的 IP。
 */
export function publicWebAddress(address: string): boolean {
  if (isIP(address) === 4) {
    return !blocked.check(address, 'ipv4')
  }

  return (
    isIP(address) === 6 &&
    new RegExp('^[23][0-9a-f]{3}:', 'i').test(address) &&
    !new RegExp('^2001:(?:0*:|0?db8:|0?2\\d:)', 'i').test(address) &&
    !new RegExp('^2002:', 'i').test(address)
  )
}

/** 仅接受无凭据的公网 HTTP(S) 网址，重定向同样校验。
 * @param value 手机提交的网址或服务器重定向目标。
 */
export function webPageUrl(value: unknown): URL {
  if (typeof value !== 'string' || value.length > 4096) {
    throw new Error('请输入有效的网页链接')
  }
  let url: URL

  try {
    url = new URL(value)
  } catch {
    throw new Error('请输入有效的网页链接')
  }
  const host = url.hostname.replace(new RegExp('^\\[|\\]$', 'g'), '')

  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    (isIP(host)
      ? !publicWebAddress(host)
      : !host.includes('.') ||
        new RegExp('(?:^|\\.)(?:localhost|local|internal)$', 'i').test(host))
  ) {
    throw new Error('仅支持不含登录凭据的公网 HTTP(S) 网页链接')
  }

  url.hash = ''

  return url
}

/** 提取静态正文，保留段落和代码换行，不向手机传递脚本或网页资源。
 * @param source 电脑下载并解码后的网页 HTML 或纯文本。
 * @param url 最终网页地址。
 * @param html 内容是否为 HTML。
 * @param limit 调用方允许返回的最大正文长度。
 */
export function extractWebPage(
  source: string,
  url: string,
  html = true,
  limit = maximumText,
): RemoteWebPage {
  let title = new URL(url).hostname
  let text = source

  if (html) {
    const $ = load(source)

    title = $('title').first().text().trim().slice(0, 200) || title

    $(
      'script,style,noscript,template,nav,header,footer,aside,form,button,svg,iframe',
    ).remove()
    const candidates = $('main,[role="main"],article').toArray()
    const largest = candidates.sort(
      (left, right) => $(right).text().length - $(left).text().length,
    )[0]
    const root = largest ? $(largest) : $('body')

    root.find('br').replaceWith('\n')

    root
      .find(
        'p,div,section,article,h1,h2,h3,h4,h5,h6,pre,blockquote,ul,ol,table,tr',
      )
      .append('\n\n')

    root.find('li').prepend('• ').append('\n')

    root.find('td,th').append('\t')

    text = root.text()
  }

  text = text
    .replace(new RegExp('\\r\\n?', 'g'), '\n')
    .replace(new RegExp('[ \\t]+\\n', 'g'), '\n')
    .replace(new RegExp('\\n[ \\t]+', 'g'), '\n')
    .replace(new RegExp('\\n{3,}', 'g'), '\n\n')
    .trim()

  if (!text) {
    throw new WebPageEmptyContentError(
      '网页未提供可读取的正文，可能需要登录或运行网页脚本',
    )
  }

  return {
    url,
    title,
    text: text.slice(0, limit),
    truncated: text.length > limit,
  }
}

/** 清理本机 HTML 富文本，仅保留排版标签与公网链接。
 * @param source UTF-8 文件内容，不信任其中的脚本和资源地址。
 */
export function sanitizeRichText(source: string): string {
  const $ = load(source)
  const allowed = new Set(
    'p div span section article h1 h2 h3 h4 h5 h6 strong b em i s del u code pre blockquote ul ol li table thead tbody tr th td br hr a'.split(
      ' ',
    ),
  )

  $(
    'script,style,noscript,template,iframe,object,embed,img,video,audio,svg,math,form,input,textarea,button',
  ).remove()

  $('body *').each((_index, element) => {
    if (!allowed.has(element.tagName)) {
      $(element).replaceWith($(element).contents())

      return
    }

    for (const attribute of Object.keys(element.attribs)) {
      if (
        element.tagName !== 'a' ||
        attribute !== 'href' ||
        !new RegExp('^https?:\\/\\/', 'i').test(element.attribs[attribute])
      ) {
        $(element).removeAttr(attribute)
      }
    }
  })

  return $('body').html() || ''
}

/** 获取环境代理或 Windows 已启用的系统代理，不加载浏览器登录信息。 */
async function webProxy(): Promise<string> {
  const environment =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy

  if (environment) {
    return environment.includes('://') ? environment : 'http://' + environment
  }

  if (process.platform !== 'win32') {
    return ''
  }
  const { stdout } = await execute(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      String.raw`$p = Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue; if ($p.ProxyEnable -eq 1) { [Console]::Write($p.ProxyServer) }`,
    ],
    { windowsHide: true, timeout: 5000, maxBuffer: 8192 },
  )
  const proxy = stdout.trim()
  const match =
    new RegExp('(?:^|;)https=([^;]+)', 'i').exec(proxy) || new RegExp('(?:^|;)http=([^;]+)', 'i').exec(proxy)
  const selected = proxy.includes('=') ? (match ? match[1] : '') : proxy

  return selected && !selected.includes('://') ? 'http://' + selected : selected
}

/** 创建公网连接；直连时校验并固定 DNS 结果，代理模式由电脑配置的代理解析域名。
 * @param proxy 电脑配置的可信 HTTP 代理地址，空值表示直连。
 */
function webDispatcher(proxy: string): Dispatcher {
  if (proxy) {
    return new ProxyAgent(proxy)
  }

  return new Agent({
    connect: {
      /** 固定已验证的 DNS 地址，防止直连访问电脑内网。
       * @param hostname 目标网页域名。
       * @param options Node 请求的 DNS 返回格式。
       * @param callback 接收验证后的地址或错误。
       */
      lookup(hostname, options, callback) {
        void lookup(hostname, { all: true })
          .then((addresses) => {
            if (
              !addresses.length ||
              addresses.some((entry) => !publicWebAddress(entry.address))
            ) {
              callback(new Error('网页域名指向非公网地址'), '', 4)

              return
            }

            if (options.all) {
              callback(null, addresses)
            } else {
              callback(null, addresses[0].address, addresses[0].family)
            }
          })
          .catch((error: Error) => callback(error, '', 4))
      },
    },
  })
}

/** 下载网页内容，限制总耗时、重定向次数和解压后的大小。
 * @param value 手机提交的公网网页地址。
 * @param connection 可选网络边界，测试时用于模拟网页响应。
 * @param signal 调用方的取消信号。
 * @param metadataSignal 仅读取公开页面头部时使用的统一超时。
 */
async function downloadWebPage(
  value: unknown,
  connection?: Dispatcher,
  metadataSignal?: AbortSignal,
) {
  let url = webPageUrl(value)
  const signal = metadataSignal || AbortSignal.timeout(25000)
  const dispatcher =
    connection || webDispatcher(metadataSignal ? '' : await webProxy())
  const readLimit = metadataSignal ? 256 * 1024 : maximumBytes

  try {
    for (let redirects = 0; redirects <= 5; redirects++) {
      if (metadataSignal) {
        url.search = ''
      }
      const response = await fetch(url, {
        dispatcher,
        signal,
        redirect: 'manual',
        headers: {
          accept: 'text/html,application/xhtml+xml,text/plain',
          'user-agent': 'CodeR/1.0 (Web page reader)',
        },
      })

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (response.body) {
          await response.body.cancel()
        }
        const location = response.headers.get('location')

        if (!location) {
          throw new Error('网页重定向缺少目标地址')
        }

        url = webPageUrl(new URL(location, url).href)

        continue
      }

      if (!response.ok) {
        if (response.body) {
          await response.body.cancel()
        }

        throw new Error(
          '网页返回 HTTP ' + response.status + '，可能需要登录或限制访问',
        )
      }
      const contentType = response.headers.get('content-type') || ''
      const html = new RegExp('^(text\\/html|application\\/xhtml\\+xml)\\b', 'i').test(contentType)

      if (!html && !new RegExp('^text\\/plain\\b', 'i').test(contentType)) {
        if (response.body) {
          await response.body.cancel()
        }

        throw new Error('该链接不是可读取的 HTML 或文本网页')
      }

      if (!response.body) {
        throw new Error('网页未返回正文')
      }
      const chunks: Uint8Array[] = []
      let size = 0

      const reader = response.body.getReader()

      while (true) {
        const result = await reader.read()

        if (result.done) {
          break
        }

        if (size + result.value.byteLength > readLimit) {
          if (metadataSignal) {
            chunks.push(result.value.subarray(0, readLimit - size))

            await reader.cancel()

            break
          }

          await reader.cancel()

          throw new Error('网页内容超过 4 MB，请改用原网站查看')
        }

        size += result.value.byteLength

        chunks.push(result.value)
      }

      reader.releaseLock()
      const encoding = new RegExp('charset\\s*=\\s*["\']?([^\\s;"\']+)', 'i').exec(contentType)
      const charset = encoding ? encoding[1] : 'utf-8'
      let source: string

      try {
        source = new TextDecoder(charset).decode(Buffer.concat(chunks))
      } catch {
        throw new Error('网页使用了暂不支持的文字编码')
      }

      return { source, url: url.href, html }
    }

    throw new Error('网页重定向次数过多')
  } catch (error) {
    if (signal.aborted) {
      throw new Error('电脑获取网页超时，请检查电脑网络后重试')
    }

    if (error instanceof TypeError) {
      throw new Error('电脑无法连接该网页，请检查电脑网络或代理设置')
    }

    throw error
  } finally {
    if (!connection) {
      await dispatcher.destroy()
    }
  }
}

/** 通过电脑网络读取网页正文。
 * @param value 手机提交的公网网页地址。
 * @param connection 可选网络边界，测试时用于模拟网页响应。
 * @param signal 调用方取消网页读取的信号。
 */
export async function readWebPage(
  value: unknown,
  connection?: Dispatcher,
  signal?: AbortSignal,
): Promise<RemoteWebPage> {
  const page = await downloadWebPage(value, connection, signal)

  return extractWebPage(page.source, page.url, page.html)
}

/** 仅提取公开作品页的标题和简介，不传递链接、网页正文或登录信息。
 * @param value 用户选入画像的作品链接。
 * @param signal 本轮作品资料读取共用的超时。
 * @param connection 可选网络边界，测试时用于模拟网页响应。
 */
export async function readMediaMetadata(
  value: string,
  signal: AbortSignal,
  connection?: Dispatcher,
) {
  const page = await downloadWebPage(value, connection, signal)

  if (!page.html) {
    return
  }
  const $ = load(page.source)

  /** 清理元数据中附带的链接和多余空白。
   * @param value 公开页头部提供的标题或简介。
   * @param limit 提交给模型的字符上限。
   */
  function clean(value: string, limit: number) {
    return value
      .replace(new RegExp('https?:\\/\\/\\S+', 'gi'), '')
      .replace(new RegExp('\\s+', 'g'), ' ')
      .trim()
      .slice(0, limit)
  }
  const title = clean(
    $('meta[property="og:title"]').attr('content') || $('title').first().text(),
    200,
  )
  const description = clean(
    $('meta[property="og:description"]').attr('content') ||
      $('meta[name="description"]').attr('content') ||
      '',
    600,
  )

  if (title || description) {
    return { title, description }
  }
}
