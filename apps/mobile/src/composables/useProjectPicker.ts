import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type {
  RemoteDirectoryPage,
  RemoteDirectorySelection,
  RemoteProject,
} from '../types/protocol'
import { isDesktopBrowser, pageVisible } from '../services/platform'
import { message } from '../services/message'
import {
  addProject,
  listDirectories,
  createDirectory,
  selectNativeDirectory,
} from '../services/project'

interface ProjectPickerOptions {
  currentPath: () => string
  disabled: () => boolean
  switchingBlocked?: () => boolean
  added: (project: RemoteProject) => void
  selected: (projectId: string) => void
  context?: () => string
}

/** 管理项目选择、电脑目录浏览和添加状态，关闭后丢弃迟到响应。
 * @param options 当前目录、不可操作状态和项目选择回调。
 */
export function useProjectPicker(options: ProjectPickerOptions) {
  const visible = ref(false)
  const adding = ref(false)
  const browsing = ref(false)
  const saving = ref(false)
  const nativePicking = ref(false)
  const switchingBlocked = computed(() => options.switchingBlocked?.() ?? false)
  const error = ref('')
  const name = ref('')
  const path = ref('')
  const page = ref<RemoteDirectoryPage | null>(null)
  let revision = 0
  let suggestedName = ''
  let pending = false
  let currentCursor: string | undefined
  let refreshTimer: ReturnType<typeof setInterval> | undefined

  /** 打开项目选择入口，电脑主动新建聊天时优先选择系统目录。
   * @param preferNative 是否由新聊天按钮主动打开系统目录窗口。
   */
  function open(preferNative = false) {
    if (options.disabled() || nativePicking.value) {
      return
    }

    if (preferNative && !switchingBlocked.value && isDesktopBrowser()) {
      void chooseNativeDirectory()

      return
    }

    revision++

    visible.value = true

    adding.value = false

    error.value = ''

    path.value = options.currentPath()

    name.value = ''

    suggestedName = ''

    page.value = null
  }

  /** 选择系统目录后注册项目并进入新聊天；取消、断线和旧响应不改变当前聊天。 */
  async function chooseNativeDirectory() {
    const ticket = ++revision
    const context = options.context?.()
    let selection: RemoteDirectorySelection | null = null

    nativePicking.value = true

    error.value = ''

    try {
      selection = await selectNativeDirectory()

      if (
        !selection ||
        ticket !== revision ||
        options.disabled() ||
        options.context?.() !== context
      ) {
        return
      }

      if (switchingBlocked.value) {
        throw new Error('请在消息提交完成后使用此目录')
      }

      const project = await addProject(selection.path, selection.name)

      if (
        ticket !== revision ||
        options.disabled() ||
        options.context?.() !== context
      ) {
        return
      }

      options.added(project)

      if (switchingBlocked.value) {
        throw new Error('项目已保存，请在消息提交完成后使用此目录')
      }

      options.selected(project.id)

      visible.value = false

      message.success('已选择项目目录')
    } catch (cause) {
      if (ticket === revision && options.context?.() === context) {
        nativePicking.value = false

        open()

        if (
          cause instanceof Error &&
          cause.message === 'Linux 服务器请使用目录浏览'
        ) {
          startAdding()

          return
        }

        if (selection) {
          adding.value = true

          path.value = selection.path

          name.value = selection.name
        }

        error.value =
          cause instanceof Error ? cause.message : '无法打开系统目录选择窗口'
      }
    } finally {
      nativePicking.value = false
    }
  }

  /** 关闭弹窗，保存过程中保留当前界面。 */
  function close() {
    if (!saving.value) {
      visible.value = false
    }
  }

  /** 读取电脑目录或下一页，不递归扫描，也不访问手机文件系统。
   * @param directory 要浏览的电脑绝对目录，空字符串表示磁盘。
   * @param cursor 电脑返回的下一页游标。
   * @param quiet 自动刷新时保留已有列表，不显示阻塞加载状态。
   */
  async function browse(directory: string, cursor?: string, quiet = false) {
    if ((pending && quiet) || saving.value || !visible.value) {
      return
    }

    if (options.disabled()) {
      if (!quiet) {
        error.value = '电脑连接不可用，请稍后重试'
      }

      return
    }
    const ticket = ++revision

    pending = true

    browsing.value = !quiet

    if (!quiet) {
      error.value = ''
    }

    try {
      const result = await listDirectories(directory.trim(), cursor)

      if (
        ticket !== revision ||
        !visible.value ||
        (quiet && path.value.trim() !== directory.trim())
      ) {
        return
      }

      if (directory.trim() === '~' && !result.path) {
        error.value =
          '电脑代理版本过旧，暂不支持用户目录入口，请选择文件夹或更新代理'
      }

      currentCursor = cursor

      page.value = result

      path.value = result.path

      if ((!name.value.trim() || name.value === suggestedName) && result.path) {
        suggestedName =
          result.path
            .replace(new RegExp('[\\\\/]+$'), '')
            .split(new RegExp('[\\\\/]'))
            .pop()
            ?.slice(0, 100) || result.path

        name.value = suggestedName
      }
    } catch (cause) {
      if (
        ticket === revision &&
        (!quiet || path.value.trim() === directory.trim())
      ) {
        error.value =
          cause instanceof Error
            ? cause.message === '项目不能为空'
              ? '电脑代理版本过旧，请停止旧代理后重新运行 npm run agent'
              : cause.message
            : '电脑目录读取失败'
      }
    } finally {
      if (ticket === revision) {
        pending = false

        browsing.value = false
      }
    }
  }

  /** 展示添加表单并浏览当前项目的电脑目录。 */
  function startAdding() {
    if (saving.value || !visible.value) {
      return
    }

    adding.value = true

    error.value = ''

    void browse(path.value || '~')
  }

  /** 在当前浏览目录下创建文件夹，并选中新目录供添加为项目。
   * @param folder 用户填写的子文件夹名称。
   */
  async function create(folder: string) {
    if (browsing.value || saving.value || !page.value?.path || !visible.value) {
      return
    }

    if (options.disabled()) {
      error.value = '电脑连接不可用，请稍后重试'

      return
    }
    const ticket = ++revision
    const parent = page.value.path

    pending = false

    saving.value = true

    error.value = ''

    try {
      const result = await createDirectory(parent, folder.trim())

      if (ticket !== revision || !visible.value) {
        return
      }

      page.value = result

      path.value = result.path

      currentCursor = undefined

      suggestedName = folder.trim()

      name.value = suggestedName

      message.success('目录已创建')
    } catch (cause) {
      if (ticket === revision) {
        error.value = cause instanceof Error ? cause.message : '新建目录失败'
      }
    } finally {
      if (ticket === revision) {
        saving.value = false
      }
    }
  }

  /** 选择已保存项目；不会创建空的服务器会话。
   * @param projectId 所选项目的电脑端标识。
   */
  function select(projectId: string) {
    if (saving.value || options.disabled() || switchingBlocked.value) {
      return
    }

    options.selected(projectId)

    close()
  }

  /** 校验并持久化新目录，成功后切换到该项目的新聊天草稿。 */
  async function save() {
    if (
      saving.value ||
      browsing.value ||
      switchingBlocked.value ||
      !path.value.trim() ||
      !name.value.trim()
    ) {
      return
    }

    if (options.disabled()) {
      error.value = '电脑连接不可用，请稍后重试'

      return
    }
    const ticket = ++revision

    pending = false

    saving.value = true

    error.value = ''

    try {
      const project = await addProject(path.value.trim(), name.value.trim())

      if (ticket !== revision) {
        return
      }

      options.added(project)

      if (switchingBlocked.value) {
        error.value = '项目已保存，请在消息提交完成后使用此目录'

        return
      }

      options.selected(project.id)

      visible.value = false

      message.success('项目已添加')
    } catch (cause) {
      if (ticket === revision) {
        error.value = cause instanceof Error ? cause.message : '添加项目失败'
      }
    } finally {
      if (ticket === revision) {
        saving.value = false
      }
    }
  }

  watch([visible, adding], ([shown, browsingDirectory]) => {
    clearInterval(refreshTimer)

    if (shown && browsingDirectory) {
      refreshTimer = setInterval(() => {
        if (
          pageVisible() &&
          page.value &&
          path.value === page.value.path &&
          !pending &&
          !saving.value
        ) {
          void browse(page.value.path, currentCursor, true)
        }
      }, 5000)
    }
  })

  watch(
    visible,
    (value) => {
      if (!value) {
        revision++

        pending = false

        browsing.value = false

        saving.value = false
      }
    },
    { flush: 'sync' },
  )

  onBeforeUnmount(() => {
    clearInterval(refreshTimer)

    revision++
  })

  return {
    visible,
    adding,
    browsing,
    saving,
    nativePicking,
    switchingBlocked,
    error,
    name,
    path,
    page,
    open,
    close,
    browse,
    startAdding,
    create,
    select,
    save,
  }
}
