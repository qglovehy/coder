import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { h, nextTick, ref, type SetupContext } from 'vue'
import { useProjectPicker } from '../src/composables/useProjectPicker'
import { transport } from '../src/services/transport'
import { message } from '../src/services/message'
import type { RemoteDirectoryPage } from '../src/types/protocol'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'

/** 构造远端 Mac 的目录响应，路径不依赖测试主机。
 * @param path 当前浏览的 Mac 路径，空字符串表示磁盘。
 */
function directoryPage(path: string): RemoteDirectoryPage {
  return {
    platform: 'darwin',
    path,
    parentPath: path ? '/' : null,
    entries: path
      ? []
      : [
          { name: 'Macintosh HD', path: '/' },
          { name: '用户目录', path: '/Users/test' },
        ],
    nextCursor: null,
  }
}

/** 模拟浏览器的设备信息并在测试结束后恢复。
 * @param context 当前测试的清理生命周期。
 * @param userAgent 电脑或移动设备的浏览器标识。
 */
function browserDevice(context: TestContext, userAgent: string) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator')

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { userAgent, maxTouchPoints: 0 },
  })

  context.after(() => {
    if (previous) {
      Object.defineProperty(globalThis, 'navigator', previous)
    } else {
      Reflect.deleteProperty(globalThis, 'navigator')
    }
  })
}

/** 等待真实按钮启动的异步请求及 Vue 视图更新。 */
async function flush() {
  await new Promise<void>((ready) => setImmediate(ready))

  await nextTick()
}

/** 收集按钮及其子节点的可见文字。
 * @param element 渲染树中的按钮或文本节点。
 */
function text(element: HostNode): string {
  return element.type === '#comment'
    ? ''
    : element.text + element.children.map(text).join('')
}

/** 点击真实模板中的可用按钮，模拟浏览器禁用状态。
 * @param element 目标按钮。
 */
async function click(element: HostNode | undefined) {
  assert.ok(element, '按钮必须存在')

  assert.ok(!element.props.disabled, '按钮必须可以操作')

  ;(element.props.onClick as (event: unknown) => void)({
    stopPropagation: () => {},
  })

  await flush()
}

/** 挂载真实项目弹窗、目录选择器和状态逻辑，仅替换远端接口及动画。
 * @param context 测试生命周期及请求替身。
 */
function fixture(context: TestContext) {
  const calls: { action: string; payload: unknown }[] = []
  const selected: string[] = []
  const added: string[] = []
  let unavailable = false
  const switchingBlocked = ref(false)
  let connection = 'first-computer'
  let respond: ((action: string, payload: unknown) => unknown) | undefined

  context.mock.method(message, 'success', () => {})

  context.mock.method(transport, 'request', async (action, payload) => {
    calls.push({ action, payload })

    if (respond) {
      return respond(action, payload)
    }
    const value = payload as { path: string; name?: string }

    if (action === 'directory.list') {
      return directoryPage(value.path === '~' ? '/Users/test' : value.path)
    }

    if (action === 'directory.create') {
      return directoryPage(value.path + '/' + value.name)
    }

    if (action === 'project.add') {
      return { id: 'new-project', name: value.name, path: value.path }
    }

    throw new Error('Unexpected action: ' + action)
  })
  const pickerComponent = compileComponent(
    new URL(
      '../src/pages/workspace/components/sidebar/DirectoryPicker.vue',
      import.meta.url,
    ),
    {
      '@/components/AppScrollView.vue': (
        _props: unknown,
        { slots }: SetupContext,
      ) => h('view', slots.default?.()),
    },
    {},
    'h5',
  )
  const dialog = compileComponent(
    new URL(
      '../src/pages/workspace/components/sidebar/ProjectDialog.vue',
      import.meta.url,
    ),
    {
      '@/components/MotionPresence.vue': (
        props: { visible: boolean },
        { slots }: SetupContext,
      ) => (props.visible ? h('view', slots.default?.()) : null),
      '@/components/AppScrollView.vue': (
        _props: unknown,
        { slots }: SetupContext,
      ) => h('view', slots.default?.()),
      './DirectoryPicker.vue': pickerComponent,
    },
    { document: { addEventListener: () => {}, removeEventListener: () => {} } },
    'h5',
  )
  const root = node('root')
  let picker!: ReturnType<typeof useProjectPicker>
  const app = renderer().createApp({
    setup: () => {
      picker = useProjectPicker({
        context: () => connection,
        currentPath: () => '',
        disabled: () => unavailable,
        switchingBlocked: () => switchingBlocked.value,
        added: (project) => added.push(project.path || ''),
        selected: (id) => selected.push(id),
      })

      return () =>
        h(dialog, {
          visible: picker.visible.value,
          adding: picker.adding.value,
          projects: [],
          currentProjectId: '',
          name: picker.name.value,
          path: picker.path.value,
          page: picker.page.value,
          browsing: picker.browsing.value,
          saving: picker.saving.value,
          switchingBlocked: picker.switchingBlocked.value,
          error: picker.error.value,
          onAdd: picker.startAdding,
          onBrowse: picker.browse,
          onCreate: picker.create,
          onSave: picker.save,
          onClose: picker.close,
          'onUpdate:name': (name: string) => (picker.name.value = name),
          'onUpdate:path': (path: string) => (picker.path.value = path),
        })
    },
  })

  app.mount(root)

  let mounted = true
  const unmount = () => {
    if (mounted) {
      mounted = false

      app.unmount()
    }
  }

  context.after(unmount)

  picker.open()

  return {
    root,
    unmount,
    picker,
    calls,
    selected,
    added,
    switchingBlocked,
    setUnavailable: (value: boolean) => (unavailable = value),
    setConnection: (value: string) => (connection = value),
    respond: (handler: typeof respond) => (respond = handler),
  }
}

test('消息提交期间可打开弹窗并浏览目录，提交完成后可使用所选目录', async (context) => {
  browserDevice(context, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)')
  const app = fixture(context)

  app.picker.close()

  app.switchingBlocked.value = true

  app.picker.open(true)

  assert.equal(app.picker.visible.value, true)

  app.picker.startAdding()

  await flush()

  const save = find(
    app.root,
    (item) => item.type === 'button' && text(item).trim() === '使用此目录',
  )!

  assert.equal(save.props.disabled, true)

  await app.picker.save()

  assert.deepEqual(
    app.calls.map(({ action }) => action),
    ['directory.list'],
  )

  app.switchingBlocked.value = false

  await flush()

  assert.equal(save.props.disabled, false)

  await app.picker.save()

  assert.deepEqual(app.selected, ['new-project'])

  assert.equal(app.picker.visible.value, false)
})

for (const platform of ['h5', 'app'] as const) {
  test(platform + ' 项目选择列表仅显示项目，不包含独立聊天分类', (context) => {
    const selected: string[] = []
    const dialog = compileComponent(
      new URL(
        '../src/pages/workspace/components/sidebar/ProjectDialog.vue',
        import.meta.url,
      ),
      {
        '@/components/MotionPresence.vue': (
          props: { visible: boolean },
          { slots }: SetupContext,
        ) => (props.visible ? h('view', slots.default?.()) : null),
        '@/components/AppScrollView.vue': (
          _props: unknown,
          { slots }: SetupContext,
        ) => h('view', slots.default?.()),
        './DirectoryPicker.vue': () => null,
      },
      {
        document: { addEventListener: () => {}, removeEventListener: () => {} },
      },
      platform,
    )
    const root = node('root')
    const app = renderer().createApp(dialog, {
      visible: true,
      adding: false,
      projects: [
        { id: 'general-chat', name: '聊天', path: '/home/chats' },
        { id: 'repository', name: '项目A', path: '/home/project' },
      ],
      currentProjectId: '',
      name: '',
      path: '',
      page: null,
      browsing: false,
      saving: false,
      error: '',
      onSelect: (id: string) => selected.push(id),
    })

    app.mount(root)

    context.after(() => app.unmount())

    assert.equal(
      find(root, (element) => element.text === '聊天'),
      undefined,
    )

    assert.ok(find(root, (element) => element.text === '项目A'))

    const option = find(
      root,
      (element) => element.props.class === 'project-option',
    )!

    ;(option.props.onClick as () => void)()

    assert.deepEqual(selected, ['repository'])
  })
}

for (const [platform, userAgent] of [
  ['Android App', 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Mobile'],
  [
    'iPhone App',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile',
  ],
] as const) {
  test(
    platform + ' 加号保留项目弹窗，不请求电脑原生目录窗口',
    async (context) => {
      browserDevice(context, userAgent)
      const app = fixture(context)

      app.picker.close()

      app.picker.open(true)

      await flush()

      assert.equal(app.picker.visible.value, true)

      assert.equal(app.picker.nativePicking.value, false)

      assert.ok(find(app.root, (item) => item.props.role === 'dialog'))

      assert.equal(app.calls.length, 0)

      assert.deepEqual(app.selected, [])
    },
  )
}

for (const [platform, userAgent, path] of [
  ['Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'C:\\Project\\测试'],
  [
    'Mac',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    '/Users/test/测试',
  ],
] as const) {
  test(
    platform + ' 新聊天直接选择系统目录并注册项目，重复点击只请求一次',
    async (context) => {
      browserDevice(context, userAgent)
      const app = fixture(context)
      let choose!: (selection: { path: string; name: string }) => void

      app.picker.close()

      app.respond((action, payload) => {
        if (action === 'directory.select') {
          return new Promise((ready) => (choose = ready))
        }
        const value = payload as { path: string; name: string }

        assert.equal(action, 'project.add')

        return { id: 'native-project', ...value }
      })

      app.picker.open(true)

      app.picker.open(true)

      await flush()

      assert.equal(app.picker.visible.value, false)

      assert.equal(app.picker.nativePicking.value, true)

      assert.equal(app.calls.length, 1)

      choose({ path, name: '测试' })

      await flush()

      assert.deepEqual(app.added, [path])

      assert.deepEqual(app.selected, ['native-project'])

      assert.equal(app.picker.nativePicking.value, false)
    },
  )
}

for (const outcome of ['cancel', 'error', 'changed', 'disabled', 'unmount']) {
  test(
    'Mac 系统目录窗口 ' + outcome + ' 时不更换聊天或注册旧目录',
    async (context) => {
      browserDevice(context, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
      const app = fixture(context)
      let choose!: (selection: unknown) => void
      let fail!: (error: Error) => void

      app.picker.close()

      app.respond(
        () =>
          new Promise((ready, reject) => {
            choose = ready

            fail = reject
          }),
      )

      app.picker.open(true)

      await flush()

      if (outcome === 'changed') {
        app.setConnection('second-computer')
      } else if (outcome === 'disabled') {
        app.setUnavailable(true)
      } else if (outcome === 'unmount') {
        app.unmount()
      }

      if (outcome === 'error') {
        fail(new Error('桌面窗口不可用'))
      } else {
        choose(
          outcome === 'cancel'
            ? null
            : { path: '/Users/test/new', name: 'new' },
        )
      }

      await flush()

      assert.equal(app.calls.length, 1)

      assert.deepEqual(app.added, [])

      assert.deepEqual(app.selected, [])

      assert.equal(app.picker.nativePicking.value, false)

      assert.equal(app.picker.visible.value, outcome === 'error')
    },
  )
}

test('Linux 新聊天自动进入服务器目录浏览，不要求桌面窗口', async (context) => {
  browserDevice(context, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)')
  const app = fixture(context)

  app.picker.close()

  app.respond((action) => {
    if (action === 'directory.select') {
      throw new Error('Linux 服务器请使用目录浏览')
    }

    assert.equal(action, 'directory.list')

    return {
      platform: 'linux',
      path: '/home/coder',
      parentPath: '/home',
      entries: [],
      nextCursor: null,
    }
  })

  app.picker.open(true)

  await flush()

  assert.equal(app.picker.visible.value, true)

  assert.equal(app.picker.adding.value, true)

  assert.equal(app.picker.page.value?.platform, 'linux')

  assert.equal(app.picker.error.value, '')

  assert.equal(
    app.calls.filter((call) => call.action === 'directory.select').length,
    1,
  )
})

test('系统选目录后注册失败保留所选路径，可直接重试且不重新打开窗口', async (context) => {
  browserDevice(context, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)')
  const app = fixture(context)
  let registrations = 0

  app.picker.close()

  app.respond((action) => {
    if (action === 'directory.select') {
      return { path: 'C:\\Project\\测试', name: '测试' }
    }

    if (++registrations === 1) {
      throw new Error('暂时无法保存项目')
    }

    return { id: 'retried-project', path: 'C:\\Project\\测试', name: '测试' }
  })

  app.picker.open(true)

  await flush()

  assert.equal(app.picker.visible.value, true)

  assert.equal(app.picker.adding.value, true)

  assert.equal(app.picker.path.value, 'C:\\Project\\测试')

  assert.equal(app.picker.name.value, '测试')

  assert.match(app.picker.error.value, new RegExp('无法保存'))

  await app.picker.save()

  assert.deepEqual(app.selected, ['retried-project'])

  assert.equal(
    app.calls.filter((call) => call.action === 'directory.select').length,
    1,
  )
})

test('Mac 添加目录按钮进入用户目录，新建文件夹后可直接保存为项目', async (context) => {
  const app = fixture(context)

  await flush()

  await click(find(app.root, (item) => item.props.class === 'add-directory'))

  assert.equal(app.picker.adding.value, true)

  assert.equal(app.picker.path.value, '/Users/test')

  await click(
    find(app.root, (item) => item.props['aria-label'] === '新建电脑目录'),
  )
  const input = find(
    app.root,
    (item) =>
      item.type === 'input' && item.props['aria-label'] === '新文件夹名称',
  )!

  assert.ok(input)

  ;(input.props.onInput as (event: unknown) => void)({
    target: { value: 'Mac 项目' },
  })

  await flush()

  await click(
    find(
      app.root,
      (item) => item.type === 'button' && text(item).trim() === '创建',
    ),
  )

  assert.equal(app.picker.path.value, '/Users/test/Mac 项目')

  assert.equal(app.picker.name.value, 'Mac 项目')

  await click(
    find(
      app.root,
      (item) => item.type === 'button' && text(item).trim() === '使用此目录',
    ),
  )

  assert.deepEqual(app.added, ['/Users/test/Mac 项目'])

  assert.deepEqual(app.selected, ['new-project'])

  assert.equal(app.picker.visible.value, false)
})

test('磁盘页新建按钮进入用户目录并展开表单，房子按钮返回用户目录', async (context) => {
  const app = fixture(context)

  app.picker.startAdding()

  await flush()

  await app.picker.browse('')

  await flush()

  await click(
    find(app.root, (item) => item.props['aria-label'] === '新建电脑目录'),
  )

  assert.equal(app.picker.path.value, '/Users/test')

  assert.ok(
    find(
      app.root,
      (item) =>
        item.type === 'input' && item.props['aria-label'] === '新文件夹名称',
    ),
  )

  await app.picker.browse('/Users/test/other')

  await flush()

  await click(find(app.root, (item) => item.props['aria-label'] === '用户目录'))

  assert.equal(app.picker.path.value, '/Users/test')
})

test('后台刷新期间点击目录立即发起导航，旧响应不覆盖新目录或留下加载状态', async (context) => {
  const app = fixture(context)

  app.picker.startAdding()

  await flush()
  let finish!: (page: RemoteDirectoryPage) => void

  app.respond(
    () => new Promise<RemoteDirectoryPage>((ready) => (finish = ready)),
  )
  const refresh = app.picker.browse('/Users/test', undefined, true)

  app.respond((_action, payload) =>
    directoryPage(
      (payload as { path: string }).path === '~'
        ? '/Users/test'
        : '/Users/test/new',
    ),
  )

  await app.picker.browse('/Users/test/new')

  finish(directoryPage('/Users/test'))

  await refresh

  assert.equal(app.picker.path.value, '/Users/test/new')

  assert.equal(app.picker.browsing.value, false)
})

test('后台刷新期间新建目录不丢弃点击，创建失败显示原因并保留输入', async (context) => {
  const app = fixture(context)

  app.picker.startAdding()

  await flush()
  let finish!: (page: RemoteDirectoryPage) => void

  app.respond(
    () => new Promise<RemoteDirectoryPage>((ready) => (finish = ready)),
  )
  const refresh = app.picker.browse('/Users/test', undefined, true)

  app.respond((action) => {
    assert.equal(action, 'directory.create')

    throw new Error('无法新建电脑目录，请检查父目录及写入权限')
  })

  await click(
    find(app.root, (item) => item.props['aria-label'] === '新建电脑目录'),
  )
  const input = find(
    app.root,
    (item) =>
      item.type === 'input' && item.props['aria-label'] === '新文件夹名称',
  )!

  ;(input.props.onInput as (event: unknown) => void)({
    target: { value: 'Mac 项目' },
  })

  await flush()

  await click(
    find(
      app.root,
      (item) => item.type === 'button' && text(item).trim() === '创建',
    ),
  )

  assert.equal(input.props.value, 'Mac 项目')

  assert.match(app.picker.error.value, new RegExp('写入权限'))

  assert.equal(app.picker.saving.value, false)

  finish(directoryPage('/Users/test/old'))

  await refresh

  assert.equal(app.picker.path.value, '/Users/test')

  assert.match(app.picker.error.value, new RegExp('写入权限'))
})

test('连接失效后点击添加目录仍打开表单并显示原因，不留下无反馈的按钮', async (context) => {
  const app = fixture(context)

  await flush()

  app.setUnavailable(true)

  await click(find(app.root, (item) => item.props.class === 'add-directory'))

  assert.equal(app.picker.adding.value, true)

  assert.match(app.picker.error.value, new RegExp('电脑连接不可用'))

  assert.ok(find(app.root, (item) => item.props.role === 'alert'))

  assert.equal(app.calls.length, 0)
})

for (const failure of [false, true]) {
  test(
    '目录刷新' +
      (failure ? '失败' : '完成') +
      '后保留用户正在输入的路径，不用旧响应覆盖输入',
    async (context) => {
      const app = fixture(context)

      app.picker.startAdding()

      await flush()
      let finish!: () => void

      app.respond(
        () =>
          new Promise<RemoteDirectoryPage>((ready, reject) => {
            finish = () =>
              failure
                ? reject(new Error('旧目录读取失败'))
                : ready(directoryPage('/Users/test'))
          }),
      )
      const refresh = app.picker.browse('/Users/test', undefined, true)

      app.picker.path.value = '/Users/test/正在填写'

      finish()

      await refresh

      assert.equal(app.picker.path.value, '/Users/test/正在填写')

      assert.equal(app.picker.page.value?.path, '/Users/test')

      assert.equal(app.picker.error.value, '')

      assert.equal(app.picker.browsing.value, false)
    },
  )
}

test('旧代理拒绝用户目录别名时，沿用磁盘列表中的用户目录路径', async (context) => {
  const app = fixture(context)

  app.respond((action, payload) => {
    assert.equal(action, 'directory.list')
    const path = (payload as { path: string }).path

    if (path === '~') {
      throw new Error('请输入电脑上的有效绝对目录')
    }

    return directoryPage(path)
  })

  app.picker.startAdding()

  await flush()

  assert.equal(app.picker.path.value, '/Users/test')

  assert.equal(app.picker.error.value, '')

  assert.deepEqual(
    app.calls.map((call) => (call.payload as { path: string }).path),
    ['~', '', '/Users/test'],
  )
})

test('更旧的代理没有用户目录入口时仍可选择磁盘并添加项目', async (context) => {
  const app = fixture(context)

  app.respond((action, payload) => {
    const value = payload as { path: string; name?: string }

    if (action === 'project.add') {
      return { id: 'old-agent-project', name: value.name, path: value.path }
    }

    if (value.path === '~') {
      throw new Error('请输入电脑上的有效绝对目录')
    }

    return value.path
      ? directoryPage(value.path)
      : { ...directoryPage(''), entries: [{ name: '磁盘', path: '/' }] }
  })

  app.picker.startAdding()

  await flush()

  assert.equal(app.picker.page.value?.entries[0].path, '/')

  assert.match(app.picker.error.value, new RegExp('代理版本过旧'))

  await app.picker.browse('/projects/old')

  await app.picker.save()

  assert.equal(app.picker.error.value, '')

  assert.deepEqual(app.added, ['/projects/old'])

  assert.deepEqual(app.selected, ['old-agent-project'])
})

test('用户目录权限或连接失败时不当作旧版本兼容，不继续请求其他路径', async (context) => {
  const app = fixture(context)

  app.respond(() => {
    throw new Error('Permission denied')
  })

  app.picker.startAdding()

  await flush()

  assert.equal(app.picker.error.value, 'Permission denied')

  assert.equal(app.calls.length, 1)
})
