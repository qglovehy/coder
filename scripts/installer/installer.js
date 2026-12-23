const token = location.hash.slice(1) || sessionStorage.getItem('coder-setup')

sessionStorage.setItem('coder-setup', token || '')

history.replaceState(null, '', location.pathname)
const primary = document.getElementById('primary')
const secondary = document.getElementById('secondary')
const detail = document.getElementById('detail')
let current = 'ready'
let autoOpened = false
let busy = false
let autoStarted = false
let operationError = ''
let platform = ''
const directoryHint = document.getElementById('directory-hint')
const directoryTooltip = document.getElementById('directory-tooltip')
const logsButton = document.getElementById('logs')
const logPanel = document.getElementById('log-panel')
const logContent = document.getElementById('log-content')

directoryHint.addEventListener('pointerenter', () => {
  directoryTooltip.hidden = false
})

directoryHint.addEventListener('focusin', () => {
  directoryTooltip.hidden = false
})

directoryHint.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    directoryTooltip.hidden = true
  }
})

/** 调用仅对当前安装页开放的本机接口。
 * @param path 固定接口路径。
 * @param method GET 或 POST。
 */
async function api(path, method = 'POST') {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 15000)

  try {
    const response = await fetch(path, {
      method,
      headers: { 'X-CodeR-Setup': token || '' },
      signal: controller.signal,
    })

    if (!response.ok) {
      throw new Error('操作未完成，请重新打开安装入口或查看日志。')
    }

    return await response.json()
  } finally {
    clearTimeout(timeout)
  }
}

/** 将安装阶段渲染为精简的步骤状态。
 * @param state 工作进程发布的当前阶段。
 */
function render(state) {
  if (current !== state.status) {
    operationError = ''
  }

  current = state.status

  platform = state.platform || ''

  if (platform === 'linux') {
    document.querySelector('.badge').textContent = '服务器安装'

    document.querySelector('footer > span:last-child').textContent = 'Linux'

    document.querySelector('.intro').textContent =
      'Linux · 配置保存在运行用户的 .coder 目录'

    document.querySelector(
      '#steps li:last-child span:nth-child(2)',
    ).textContent = '服务器启动配置'
  }

  detail.textContent = operationError || state.detail

  document.getElementById('directory').textContent = state.directory

  document.getElementById('directory-tooltip').textContent = state.directory

  document.getElementById('title').textContent =
    current === 'completed'
      ? '准备就绪，开始工作'
      : current === 'failed'
        ? '这一步需要重试'
        : current === 'running'
          ? '正在准备你的工作台'
          : '几步准备，即刻开始'

  document.querySelectorAll('#steps li').forEach((item, index) => {
    const step = index === 0 ? 0 : index + 1
    const done = step < state.step || current === 'completed'
    const active = step === state.step

    if (index === 2) {
      item.querySelector('.step-label').textContent = 'CLI 工具'
    }

    item.className = done
      ? 'done'
      : active
        ? current === 'failed'
          ? 'failed'
          : 'active'
        : ''

    item.querySelector('.step-dot').textContent = done ? '✓' : index + 1

    item.querySelector('.step-state').textContent = done
      ? '已就绪'
      : active
        ? current === 'failed'
          ? '未完成'
          : '进行中'
        : '待准备'
  })

  primary.textContent =
    current === 'completed'
      ? '打开 CodeR'
      : current === 'failed'
        ? '重试安装'
        : current === 'running'
          ? '正在准备…'
          : '开始安装'

  primary.disabled = current === 'running' || busy

  secondary.hidden = current !== 'completed'

  if (platform === 'linux') {
    secondary.hidden = true
  }

  secondary.textContent = '打开配置目录'

  document.getElementById('logs').hidden = current !== 'failed'
}

/** 打开已准备好的工作台，在同一标签页继续账号登录。 */
async function openWorkspace() {
  const result = await api('/open')

  location.replace(result.url)

  autoOpened = true
}

/** 处理安装、重试和成功后的主操作。 */
async function proceed() {
  if (busy || autoOpened) {
    return
  }

  busy = true

  operationError = ''

  primary.disabled = true

  try {
    if (current === 'completed') {
      detail.textContent = '正在打开 CodeR…'

      await openWorkspace()
    } else {
      await api('/start')
    }
  } catch (error) {
    operationError = error.message

    detail.textContent = operationError
  } finally {
    busy = false

    primary.disabled = current === 'running'
  }
}

primary.addEventListener('click', proceed)

secondary.addEventListener('click', () =>
  api('/directory').catch((error) => {
    detail.textContent = error.message
  }),
)

/** 在安装页直接显示日志，读取失败时保留反馈并允许重新加载。 */
async function showLogs() {
  if (logsButton.disabled) {
    return
  }

  logsButton.disabled = true

  logPanel.hidden = false

  logContent.textContent = '正在读取日志…'

  try {
    const result = await api('/logs', 'GET')

    logContent.textContent = result.logs
      .map((log) => '【' + log.name + '】\n' + log.content)
      .join('\n\n')
  } catch (error) {
    logContent.textContent = '无法读取日志：' + error.message
  } finally {
    logsButton.disabled = false

    logsButton.textContent = '刷新日志'
  }
}

logsButton.addEventListener('click', showLogs)

document.getElementById('close-logs').addEventListener('click', () => {
  logPanel.hidden = true

  logsButton.textContent = '查看日志'
})

/** 轮询安装状态，窗口保持打开时更新安装状态。 */
async function poll() {
  try {
    const state = await api('/state', 'GET')

    render(state)

    if (state.autoStart && current === 'ready' && !autoStarted) {
      autoStarted = true

      await proceed()
    }

    if (current === 'completed' && !state.workerRunning && !autoOpened) {
      await proceed()
    }
  } catch (error) {
    detail.textContent = error.message
  } finally {
    if (!autoOpened) {
      setTimeout(poll, 1000)
    }
  }
}

void poll()
