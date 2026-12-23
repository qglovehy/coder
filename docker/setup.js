const form = document.getElementById('configuration')
const token = document.getElementById('token')
const toggleToken = document.getElementById('toggle-token')
const copyTokenCommand = document.getElementById('copy-token-command')
const copyStatus = document.getElementById('copy-status')
const result = document.getElementById('result')
const importBackup = document.getElementById('import-backup')
const backupFile = document.getElementById('backup-file')
const buttons = form.querySelectorAll('button')
let busy = false
let restoredPreferences

toggleToken.addEventListener('click', () => {
  const visible = token.type === 'password'
  const label = visible ? '隐藏口令' : '显示口令'

  token.type = visible ? 'text' : 'password'

  toggleToken.setAttribute('aria-label', label)

  toggleToken.title = label
})

/** 使用浏览器的同步复制能力，兼容普通 HTTP 页面。
 * @param text 要复制的命令。
 */
function copyWithSelection(text) {
  const field = document.createElement('textarea')
  const activeElement = document.activeElement

  field.value = text

  field.readOnly = true

  field.tabIndex = -1

  field.className = 'clipboard-helper'

  document.body.appendChild(field)

  try {
    field.select()

    field.setSelectionRange(0, text.length)

    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    field.remove()

    activeElement?.focus()
  }
}

copyTokenCommand.addEventListener('click', async () => {
  const command = document.getElementById('token-command').textContent
  let copied = false

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(command)

      copied = true
    }
  } catch {
    // 剪贴板权限受限时，继续尝试同步复制。
  }

  copied ||= copyWithSelection(command)

  copyStatus.textContent = copied
    ? '命令已复制'
    : '复制失败，请选中命令后手动复制。'
})

/** 在请求进行时锁定操作按钮。
 * @param value 是否正在处理请求。
 */
function setBusy(value) {
  busy = value

  token.readOnly = value

  buttons.forEach((button) => {
    button.disabled = value
  })
}

/** 校验连接口令并进入工作台。 */
async function enterWorkspace() {
  if (busy) {
    return
  }
  const connectionToken = token.value.trim()

  if (!connectionToken) {
    result.textContent = '请输入连接口令'

    token.focus()

    return
  }

  setBusy(true)

  result.textContent = '正在校验连接口令…'

  try {
    const response = await fetch('/container/config', {
      method: 'HEAD',
      headers: { Authorization: 'Bearer ' + connectionToken },
      signal: AbortSignal.timeout(10000),
    })

    if (response.status === 403) {
      result.textContent = '连接口令无效'

      token.focus()

      return
    }

    if (response.status !== 204) {
      throw new Error('无法校验连接口令，请重试')
    }

    sessionStorage.setItem(
      'coder-container-connection',
      JSON.stringify({
        token: connectionToken,
        preferences: restoredPreferences,
      }),
    )

    location.assign('/?workspace=1#/pages/workspace/index')
  } catch (error) {
    result.textContent = error.message

    return false
  } finally {
    setBusy(false)
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault()

  void enterWorkspace()
})

importBackup.addEventListener('click', () => {
  if (!token.value.trim()) {
    result.textContent = '请输入当前部署的连接口令'

    token.focus()

    return
  }

  backupFile.click()
})

backupFile.addEventListener('change', async () => {
  const file = backupFile.files[0]

  backupFile.value = ''

  if (!file || busy || !token.value.trim()) {
    return
  }

  if (
    !new RegExp('\\.zip$', 'i').test(file.name) ||
    !file.size ||
    file.size > 32 * 1024 ** 2
  ) {
    result.textContent = '请选择 32 MB 以内的 CodeR 配置备份 ZIP'

    return
  }

  if (
    !confirm(
      '导入将覆盖备份中对应的配置并重新启动 CodeR，请先结束正在运行的任务。继续导入？',
    )
  ) {
    return
  }

  setBusy(true)

  result.textContent = '正在恢复配置…'

  try {
    const response = await fetch('/container/backup', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token.value.trim(),
        'Content-Type': 'application/zip',
      },
      body: file,
    })
    const value = await response.json()

    if (!response.ok) {
      throw new Error(value.error || '恢复配置失败')
    }

    if (typeof value.token === 'string' && value.token) {
      token.value = value.token

      restoredPreferences = value.preferences
    }

    result.textContent = '配置已恢复，可以进入 CodeR'
  } catch (error) {
    result.textContent = error.message
  } finally {
    setBusy(false)
  }
})
