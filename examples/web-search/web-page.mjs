import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { load } from 'cheerio'
import { Agent, fetch } from 'undici'
const maximumBytes = 4 * 1024 * 1024
const maximumText = 60000
const blocked = new BlockList()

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
]) {
  blocked.addSubnet(address, prefix, 'ipv4')
}
/** 判断地址是否可用于公网网页访问。
 * @param address DNS 返回或网址中直接填写的 IP。
 */
export function publicWebAddress(address) {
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
export function webPageUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) {
    throw new Error('请输入有效的网页链接')
  }
  let url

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
export function extractWebPage(source, url, html = true, limit = maximumText) {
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
    throw new Error('网页未提供可读取的正文，可能需要登录或运行网页脚本')
  }

  return {
    url,
    title,
    text: text.slice(0, limit),
    truncated: text.length > limit,
  }
}
/** 建立到已校验公网地址的连接。 */
function webDispatcher() {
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
          .catch((error) => callback(error, '', 4))
      },
    },
  })
}
/** 下载网页内容，限制总耗时、重定向次数和解压后的大小。
 * @param value 手机提交的公网网页地址。
 * @param cancellation 工具的取消信号。
 */
async function downloadWebPage(value, cancellation) {
  let url = webPageUrl(value)
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(25000)])
  const dispatcher = webDispatcher()

  try {
    for (let redirects = 0; redirects <= 5; redirects++) {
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
      const html = new RegExp(
        '^(text\\/html|application\\/xhtml\\+xml)\\b',
        'i',
      ).test(contentType)

      if (!html && !new RegExp('^text\\/plain\\b', 'i').test(contentType)) {
        if (response.body) {
          await response.body.cancel()
        }
        throw new Error('该链接不是可读取的 HTML 或文本网页')
      }

      if (!response.body) {
        throw new Error('网页未返回正文')
      }
      const chunks = []
      let size = 0
      const reader = response.body.getReader()

      while (true) {
        const result = await reader.read()

        if (result.done) {
          break
        }

        if (size + result.value.byteLength > maximumBytes) {
          await reader.cancel()
          throw new Error('网页内容超过 4 MB，请改用原网站查看')
        }

        size += result.value.byteLength

        chunks.push(result.value)
      }

      reader.releaseLock()
      const encoding = new RegExp(
        'charset\\s*=\\s*["\']?([^\\s;"\']+)',
        'i',
      ).exec(contentType)
      const charset = encoding ? encoding[1] : 'utf-8'
      let source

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
    await dispatcher.destroy()
  }
}
/** 读取公开链接。
 * @param value 网页地址。
 * @param limit 返回的正文字符上限。
 * @param signal 工具的取消信号。
 */
export async function readWebPage(value, limit, signal) {
  const page = await downloadWebPage(value, signal)

  return extractWebPage(page.source, page.url, page.html, limit)
}

/** 搜索公开网页，只将搜索词发送给必应并返回有限的来源摘要。
 * @param value 模型生成的短搜索词。
 * @param signal 本次工具调用的取消信号。
 * @param connection 可选网络边界，测试时模拟搜索服务。
 */
export async function searchWeb(value, signal, connection) {
  if (typeof value !== 'string' || !value.trim() || value.length > 300) {
    throw new Error('请输入 1 至 300 字的网页搜索词')
  }
  const url = new URL('https://cn.bing.com/search?format=rss')

  url.searchParams.set('q', value.trim())
  const dispatcher = connection || webDispatcher()
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(12000)])

  try {
    const options = {
      dispatcher,
      redirect: 'manual',
      signal: requestSignal,
    }
    const results = await readSearchResults(await fetch(url, options), 'rss')

    if (results?.length) {
      return results
    }

    url.searchParams.delete('format')
    const fallback = await readSearchResults(await fetch(url, options), 'html')

    if (!fallback && !results) {
      throw new Error('必应未提供可读取的搜索结果')
    }

    return fallback ?? results
  } finally {
    if (!connection) {
      await dispatcher.destroy()
    }
  }
}

/** 解析必应搜索响应，区分服务错误、格式异常和空结果。
 * @param response 搜索服务响应。
 * @param format 当前请求的结果格式。
 */
async function readSearchResults(response, format) {
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel()

    return undefined
  }

  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error('网页搜索服务返回 HTTP ' + response.status)
  }
  const chunks = []
  let size = 0

  for await (const chunk of response.body) {
    size += chunk.byteLength

    if (size > 1024 * 1024) {
      throw new Error('网页搜索响应超过大小限制')
    }

    chunks.push(chunk)
  }
  const rss = format === 'rss'
  const $ = load(Buffer.concat(chunks).toString('utf8'), { xml: rss })

  if (!$(rss ? 'rss > channel' : '#b_results').length) {
    return undefined
  }
  const results = []
  const seen = new Set()

  for (const element of $(
    rss ? 'rss > channel > item' : '#b_results li.b_algo',
  ).toArray()) {
    const item = $(element)
    const heading = rss ? item.children('title') : item.find('h2 a').first()
    const title = heading.text().trim().slice(0, 200)

    if (!title) {
      continue
    }

    try {
      const source = webPageUrl(
        rss ? item.children('link').text().trim() : heading.attr('href'),
      )

      if (seen.has(source.href)) {
        continue
      }

      seen.add(source.href)
      const snippet = rss
        ? load(item.children('description').text(), {}, false).root().text()
        : item.find('.b_caption p, p').first().text()

      results.push({
        title,
        url: source.href,
        snippet: snippet.trim().slice(0, 500),
      })

      if (results.length === 8) {
        break
      }
    } catch {
      // 搜索结果可能包含无效链接，继续检查其他来源。
    }
  }

  return results
}
