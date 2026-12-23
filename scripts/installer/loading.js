const token = location.hash.slice(1) || sessionStorage.getItem('coder-setup')
const detail = document.getElementById('detail')
const details = document.getElementById('details')

sessionStorage.setItem('coder-setup', token)

history.replaceState(null, '', location.pathname)

details.href = '/#' + token

/** 在限定时间内读取启动状态或工作台地址，避免断线后一直等待。
 * @param path 固定的启动服务接口路径。
 * @param method 状态查询或打开工作台所用的请求方法。
 */
async function api(path, method = 'GET') {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 5000)

  try {
    const response = await fetch(path, {
      method,
      headers: { 'X-CodeR-Setup': token },
      signal: controller.signal,
    })

    if (!response.ok) {
      throw new Error('启动服务暂时不可用')
    }

    return await response.json()
  } finally {
    clearTimeout(timeout)
  }
}

/** 等待后台服务就绪，在当前标签页进入工作台或需要处理的安装页。 */
async function poll() {
  let retryDelay = 400

  try {
    const state = await api('/state')

    if (state.status === 'failed' || state.status === 'waiting-git') {
      location.replace(details.href)

      return
    }

    if (state.status === 'completed' && !state.workerRunning) {
      detail.textContent = '正在进入工作台…'
      const connection = await api('/open', 'POST')

      location.replace(connection.url)

      return
    }

    detail.textContent =
      state.step >= 4 ? '正在启动本机服务…' : '正在准备启动环境…'
  } catch {
    detail.textContent = '连接暂时未完成，正在重试。可查看启动详情。'

    retryDelay = 1000
  }

  setTimeout(poll, retryDelay)
}

void poll()
