const token =
  location.hash.slice(1) || sessionStorage.getItem('coder-uninstall')
const keep = document.getElementById('keep-config')
const action = document.getElementById('uninstall')
const cancel = document.getElementById('cancel')
const feedback = document.getElementById('feedback')
const detail = document.getElementById('detail')
const summary = document.getElementById('config-summary')
let busy = false
let completed = false
let ready = false
let submitting = false
let closed = false
let closing = false

sessionStorage.setItem('coder-uninstall', token)

history.replaceState(null, '', location.pathname)

/** 明确反映私有目录的保留选择，删除配置时按钮直接显示对应后果。 */
function updateChoice() {
  action.textContent = keep.checked ? '卸载' : '卸载并删除配置'

  summary.textContent = keep.checked
    ? '账号、配置和记录将保留。'
    : '账号、配置和记录将一并删除，无法恢复。'
}

/** 调用当前一次性卸载服务；不向网页开放路径或进程参数。
 * @param path 固定服务接口。
 * @param body 仅包含保留配置选择的请求体。
 */
async function api(path, body) {
  const base = location.pathname.startsWith('/__coder/uninstall/')
    ? '/__coder/uninstall'
    : ''
  const response = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'X-CodeR-Uninstall': token,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10000),
  })

  if (!response.ok) {
    throw new Error(
      response.status === 403
        ? '卸载页面已失效，请重新双击卸载文件。'
        : '操作尚未完成，请重试。',
    )
  }

  return response.json()
}

/** 显示实际后台状态；失败保留重试入口，成功后停止轮询。 */
async function refresh() {
  if (closed) {
    return
  }

  try {
    const state = await api('/state')

    document.getElementById('workspace').textContent = state.workspace

    document.getElementById('directory').textContent = state.directory

    ready = true

    busy =
      submitting || !['ready', 'failed', 'completed'].includes(state.status)

    completed = state.status === 'completed'

    keep.disabled = busy || completed

    action.disabled = busy || completed

    cancel.disabled = busy

    if (state.detail) {
      feedback.hidden = false

      detail.textContent = state.detail
    }

    if (completed) {
      document.getElementById('title').textContent = '卸载完成'

      action.hidden = true

      cancel.textContent = '完成'

      cancel.className = 'primary uninstall-complete'

      return
    }
  } catch (error) {
    feedback.hidden = false

    detail.textContent = error.message

    action.disabled = !ready || busy
  }

  setTimeout(refresh, 600)
}

keep.addEventListener('change', updateChoice)

action.addEventListener('click', async () => {
  if (busy || !ready || completed) {
    return
  }

  busy = true

  submitting = true

  action.disabled = true

  keep.disabled = true

  cancel.disabled = true

  try {
    await api('/uninstall', { keepConfig: keep.checked })
  } catch (error) {
    busy = false

    action.disabled = false

    keep.disabled = false

    cancel.disabled = false

    feedback.hidden = false

    detail.textContent = error.message
  } finally {
    submitting = false
  }
})

cancel.addEventListener('click', async () => {
  if (busy || closing || closed) {
    return
  }

  closing = true

  cancel.disabled = true

  try {
    await api('/close', {})
  } catch {
    if (!completed) {
      closing = false

      cancel.disabled = false

      detail.textContent = '关闭未完成，请重试。'

      feedback.hidden = false

      return
    }
  }

  closed = true

  document.getElementById('title').textContent = completed
    ? '卸载完成'
    : '已取消卸载'

  action.hidden = true

  cancel.hidden = true

  keep.disabled = true

  window.close()

  // 浏览器可能拒绝关闭已有历史的普通标签页，此时退出卸载页面，避免留下无按钮的界面。
  setTimeout(() => {
    if (!window.closed) {
      location.replace('about:blank')
    }
  }, 200)
})

updateChoice()

void refresh()
