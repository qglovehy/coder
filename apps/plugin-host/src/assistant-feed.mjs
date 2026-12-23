import { lookup } from 'node:dns'
import { get } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { load } from 'cheerio'

const blocked = new BlockList()
const maxBytes = 1024 * 1024

for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
]) {
  blocked.addSubnet(address, prefix)
}

export const feedSources = [
  {
    name: '中新网即时新闻',
    url: 'https://www.chinanews.com.cn/rss/scroll-news.xml',
  },
]

/** 仅接受无需登录的公网 HTTPS 订阅地址。
 * @param value 拟保存的订阅地址。
 */
export function feedUrl(value) {
  const url =
    typeof value === 'string' && value.length <= 1024 && URL.parse(value)

  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    url.search ||
    !url.hostname.includes('.') ||
    isIP(url.hostname) ||
    new RegExp('\\.(?:local|internal|localhost)\\.?$', 'i').test(url.hostname)
  ) {
    throw new Error('请提供无需登录的公网 HTTPS 订阅地址，不含查询参数')
  }

  return url
}

/** 校验 DNS 返回的 IPv4 地址，并将已校验地址直接交给 HTTPS 连接。
 * @param hostname 订阅域名。
 * @param options HTTPS 客户端请求的地址格式。
 * @param callback 把可用地址交给连接。
 */
function publicLookup(hostname, options, callback) {
  lookup(hostname, { all: true, family: 4 }, (error, addresses) => {
    if (
      error ||
      !addresses.length ||
      addresses.some(({ address }) => blocked.check(address))
    ) {
      callback(new Error('订阅域名未解析到可用的公网地址'))
    } else if (options.all) {
      callback(null, addresses)
    } else {
      callback(null, addresses[0].address, 4)
    }
  })
}

/** 把订阅记录转成标题、时间和链接，兼容 RSS 2.0 与 Atom。
 * @param source 订阅服务给出的 XML。
 * @param url 已校验的订阅地址。
 * @param limit 最多展示的记录数。
 */
export function formatFeed(source, url, limit) {
  const $ = load(source, { xml: true })
  const channel = $('rss > channel, feed').first()

  if (!channel.length) {
    throw new Error('来源没有返回有效的 RSS 或 Atom 订阅')
  }

  const seen = new Set()
  const entries = []

  for (const entry of channel.children('item, entry').toArray()) {
    const item = $(entry)
    const links = item.children('link')
    const title = item
      .children('title')
      .first()
      .text()
      .replace(new RegExp('\\s+', 'g'), ' ')
      .trim()
      .slice(0, 300)
    const href =
      links.filter(':not([rel]), [rel="alternate"]').first().attr('href') ||
      links.first().text().trim()
    const link = href && href.length <= 1024 && URL.parse(href, url)

    if (
      !title ||
      !link ||
      !['https:', 'http:'].includes(link.protocol) ||
      link.username ||
      link.password ||
      seen.has(link.href)
    ) {
      continue
    }

    seen.add(link.href)
    const date = item
      .children('pubDate, published, updated')
      .first()
      .text()
      .trim()
      .slice(0, 80)

    entries.push(`${title}${date ? '\n' + date : ''}\n${link.href}`)

    if (entries.length === limit) {
      break
    }
  }

  if (!entries.length && channel.children('item, entry').length) {
    throw new Error('订阅条目缺少有效的标题或链接')
  }

  return { text: entries.join('\n\n') || '此订阅暂无条目' }
}

/** 读取公网 HTTPS 文本，限制时间和大小并拒绝重定向。
 * @param source 已登记的公网地址。
 * @param signal 工具调用的取消信号。
 */
export async function readPublicText(source, signal) {
  const url = feedUrl(source)
  const deadline = AbortSignal.timeout(10000)
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline

  return new Promise((resolve, reject) => {
    const request = get(
      url,
      {
        lookup: publicLookup,
        signal: requestSignal,
        headers: {
          accept:
            'application/json, application/rss+xml, application/atom+xml, application/xml, text/*',
        },
      },
      async (response) => {
        try {
          if (response.statusCode !== 200) {
            throw new Error('数据来源返回 HTTP ' + response.statusCode)
          }

          let bytes = 0
          const chunks = []

          for await (const chunk of response) {
            bytes += chunk.length

            if (bytes > maxBytes) {
              throw new Error('来源内容超过 1 MB')
            }

            chunks.push(chunk)
          }

          resolve(Buffer.concat(chunks).toString('utf8'))
        } catch (error) {
          response.destroy()

          reject(deadline.aborted ? new Error('数据来源响应超时') : error)
        }
      },
    )

    request.on('error', (error) =>
      reject(
        deadline.aborted
          ? new Error('数据来源响应超时')
          : new Error(signal?.aborted ? '工具请求已取消' : '无法连接数据来源', {
              cause: error,
            }),
      ),
    )
  })
}

/** 保持已安装订阅工具的解析行为。
 * @param source 已登记的订阅地址。
 * @param limit 最多展示的记录数。
 * @param signal 工具调用的取消信号。
 */
export async function readFeed(source, limit, signal) {
  const url = feedUrl(source)

  return formatFeed(await readPublicText(url.href, signal), url, limit)
}
