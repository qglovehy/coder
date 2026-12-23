import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
} from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { request } from 'node:http'
import { JSON_SCHEMA, load } from 'js-yaml'

const uploadLimit = 96 * 1024
const selector = 'CodeR-Proxy'
const autoGroup = 'Auto'

/** 为旧版自动代理补上手动选择组，沿用现有上传或订阅来源。
 * @param value 已生成的 Mihomo 配置。
 */
export function withDockerProxySelector(value) {
  if (!value.rules?.includes('MATCH,Auto')) {
    return value
  }
  const source = value['proxy-groups']?.find(
    (group) => group.name === autoGroup,
  )

  if (!source) {
    return value
  }

  return {
    ...value,
    profile: { ...value.profile, 'store-selected': true },
    'proxy-groups': [
      ...value['proxy-groups'],
      {
        name: selector,
        type: 'select',
        proxies: [autoGroup, ...(source.proxies || [])],
        ...(source.use ? { use: source.use } : {}),
      },
    ],
    rules: ['MATCH,' + selector],
  }
}

/** 访问 Mihomo 的私有控制入口，只读或切换固定选择组。
 * @param endpoint 容器的 socket 路径或桌面端带认证的回环连接参数。
 * @param name 可选的节点名称。省略时读取选择组。
 */
function proxySelectorRequest(endpoint, name) {
  return new Promise((resolve, reject) => {
    const call = request(
      {
        ...(typeof endpoint === 'string' ? { socketPath: endpoint } : endpoint),
        agent: false,
        path: '/proxies/' + selector,
        method: name === undefined ? 'GET' : 'PUT',
        signal: AbortSignal.timeout(5000),
        headers: {
          ...(typeof endpoint === 'string' ? {} : endpoint.headers),
          'Content-Type': 'application/json',
        },
      },
      (response) => {
        let body = ''

        response.setEncoding('utf8')

        response.on('data', (chunk) => {
          body += chunk
        })

        response.once('error', reject)

        response.once('end', () => {
          try {
            if (name !== undefined && response.statusCode === 204) {
              resolve()
            } else if (name === undefined && response.statusCode === 200) {
              resolve(JSON.parse(body))
            } else {
              reject(new Error('代理节点操作失败'))
            }
          } catch (error) {
            reject(error)
          }
        })
      },
    )

    call.once('error', reject)

    call.end(name === undefined ? undefined : JSON.stringify({ name }))
  })
}

/** 获取当前代理及可选节点，响应仅包含节点名称。
 * @param directory 容器私有配置目录。
 * @param socketPath 容器私有 socket 路径。
 */
export async function dockerProxyStatus(directory, socketPath) {
  const config = readDockerProxy(directory)

  if (!config.enabled) {
    return config
  }
  const { all, now } = await proxySelectorRequest(socketPath)

  return { ...config, nodes: all, selectedNode: now }
}

/** 只允许选择当前组中存在的节点。
 * @param directory 容器私有配置目录。
 * @param socketPath 容器私有 socket 路径。
 * @param name 选择的节点名称。
 */
export async function selectDockerProxy(directory, socketPath, name) {
  const state = await dockerProxyStatus(directory, socketPath)

  if (typeof name !== 'string' || !state.nodes?.includes(name)) {
    throw new Error('请选择当前列表中的代理节点')
  }

  await proxySelectorRequest(socketPath, name)
}

/** 提取 Clash 文件中的节点，容器继续管理监听地址和转发规则。
 * @param file 上传的原文件名和 UTF-8 内容。
 */
function uploadedNodes(file) {
  const { name, content } = file || {}

  if (
    typeof name !== 'string' ||
    name.length > 160 ||
    !new RegExp('^.+\\.ya?ml$', 'i').test(name) ||
    new RegExp('[/\\\\]|\\p{Cc}', 'u').test(name) ||
    typeof content !== 'string' ||
    !content.trim() ||
    Buffer.byteLength(content) > uploadLimit
  ) {
    throw new Error('请选择 96 KB 以内的 .yml 或 .yaml 文件')
  }

  try {
    const { proxies } = load(content, { schema: JSON_SCHEMA }) || {}

    if (!Array.isArray(proxies) || !proxies.length || proxies.length > 1000) {
      throw new Error('missing proxies')
    }
    let values = 0
    const nodes = JSON.parse(
      JSON.stringify(proxies, (_key, value) => {
        if (++values > 12000) {
          throw new Error('too many values')
        }

        return value
      }),
    )

    return { name, nodes }
  } catch {
    throw new Error('文件应包含有效的 Clash proxies 节点列表')
  }
}

/** 生成仅供容器内部访问的代理配置；订阅 URL 不进入日志或镜像。
 * @param input 用户提交的启用状态及 Clash 订阅地址。
 * @param previous 已保存的配置，用于继续使用上传的节点。
 */
export function dockerProxyConfiguration(input, previous = {}) {
  if (!input || typeof input.enabled !== 'boolean') {
    throw new Error('请选择是否启用代理')
  }
  const subscription =
    typeof input.subscription === 'string' ? input.subscription.trim() : ''
  const upload = input.file
    ? uploadedNodes(input.file)
    : input.useSavedFile && previous['x-coder-upload-name']
      ? { name: previous['x-coder-upload-name'], nodes: previous.proxies }
      : null

  if (subscription.length > 4096) {
    throw new Error('订阅地址过长')
  }

  if (input.enabled && !upload) {
    let url

    try {
      url = new URL(subscription)
    } catch {
      throw new Error('请输入有效的 Clash 订阅地址')
    }

    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.hash
    ) {
      throw new Error('订阅地址必须为 HTTP 或 HTTPS 地址')
    }
  }

  return withDockerProxySelector({
    'mixed-port': 7890,
    'allow-lan': false,
    'bind-address': '127.0.0.1',
    'external-controller': '',
    'log-level': 'silent',
    mode: 'rule',
    ...(upload
      ? {
          'x-coder-upload-name': upload.name,
          proxies: upload.nodes,
          ...(input.enabled
            ? {
                'proxy-groups': [
                  {
                    name: 'Auto',
                    type: 'url-test',
                    proxies: upload.nodes.map((node) => node?.name),
                    url: 'https://www.gstatic.com/generate_204',
                    interval: 300,
                  },
                ],
              }
            : {}),
        }
      : input.enabled
        ? {
            'proxy-providers': {
              subscription: {
                type: 'http',
                url: subscription,
                path: './providers/subscription.yaml',
                interval: 3600,
                'health-check': {
                  enable: true,
                  url: 'https://www.gstatic.com/generate_204',
                  interval: 300,
                },
              },
            },
            'proxy-groups': [
              {
                name: 'Auto',
                type: 'url-test',
                use: ['subscription'],
                url: 'https://www.gstatic.com/generate_204',
                interval: 300,
              },
            ],
          }
        : {}),
    rules: [input.enabled ? 'MATCH,Auto' : 'MATCH,DIRECT'],
  })
}

/** 读取用户可编辑的代理选项，其他容器内部参数不暴露。
 * @param directory 容器私有配置目录。
 */
export function readDockerProxy(directory) {
  const file = join(directory, 'clash/config.json')

  if (!existsSync(file)) {
    return { enabled: false, subscription: '' }
  }
  const value = JSON.parse(readFileSync(file, 'utf8'))
  const subscription =
    value['proxy-providers']?.subscription?.url ||
    value['x-coder-subscription'] ||
    ''
  const fileName = value['x-coder-upload-name']

  return {
    enabled:
      value.rules?.includes('MATCH,Auto') === true ||
      value.rules?.includes('MATCH,' + selector) === true,
    subscription,
    ...(fileName ? { fileName } : {}),
  }
}

/** 原子写入容器私有文件，失败不留下半份配置。
 * @param file 固定受控路径。
 * @param value 可序列化配置内容。
 */
export function writeDockerJson(file, value) {
  const temporary = file + '.' + randomUUID() + '.next'

  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
  })

  renameSync(temporary, file)
}

/** 初始化独立数据卷中的目录及默认直连配置，不依赖宿主机文件。
 * @param directory 容器的 .coder 目录。
 */
export function initializeDockerData(directory) {
  for (const name of ['clash', 'logs', 'cli', 'agent']) {
    mkdirSync(join(directory, name), { recursive: true, mode: 0o700 })
  }

  if (!existsSync(join(directory, 'clash/config.json'))) {
    writeDockerJson(
      join(directory, 'clash/config.json'),
      dockerProxyConfiguration({ enabled: false }),
    )
  }
}
