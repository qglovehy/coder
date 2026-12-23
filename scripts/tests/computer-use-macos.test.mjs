import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { Script, createContext } from 'node:vm'

const source = readFileSync(
  new URL('../computer-use-macos.jxa', import.meta.url),
  'utf8',
)

/** 运行真实 JXA 入口，仅替换 Apple 框架，不在测试电脑发出键鼠输入。
 * @param options 权限、会话、显示器及原生事件的边界条件。
 */
function fixture(options = {}) {
  const state = {
    session: { kCGSSessionOnConsoleKey: true, kCGSessionLoginDoneKey: true },
    screenRecording: true,
    accessibility: true,
    screens: [{ origin: { x: 0, y: 0 }, size: { width: 2560, height: 1440 } }],
    secureInput: false,
    events: [],
    released: [],
    requests: [],
    tasks: [],
    unlocks: 0,
    panels: [],
    files: new Set(),
    drawnText: [],
    monitorsRemoved: 0,
    pid: 12345,
    ...options,
  }
  let input
  let clock = 0

  /** 模拟有明确空值语义的 Cocoa 包装对象。
   * @param value Cocoa 对象所包装的原始值。
   */
  function box(value) {
    return {
      value,
      isNil: () => value === null,
      dataUsingEncoding: () => ({ bytes: [...Buffer.from(value, 'utf16le')] }),
      base64EncodedStringWithOptions: () => box('anBlZy1maXh0dXJl'),
      writeToFileAtomicallyEncodingError: (path) => {
        state.files.add(path)

        return true
      },
      drawInRectWithAttributes: (rect, attributes) => {
        state.drawnText.push({
          text: value,
          rect,
          attributes: { ...attributes.values },
        })
      },
    }
  }

  /** 构造待发送的 Quartz 事件，测试只记录参数。
   * @param type 事件类别。
   * @param fields 对应事件的位置、按键等字段。
   */
  function event(type, fields) {
    return { type, ...fields }
  }
  const native = Object.assign(box, {
    CGSessionCopyCurrentDictionary: () => box(state.session),
    CGPreflightScreenCaptureAccess: () => state.screenRecording,
    AXIsProcessTrusted: () => state.accessibility,
    CGRequestScreenCaptureAccess: () => {
      state.requests.push('screenRecording')

      state.screenRecording = Boolean(state.grantOnRequest)
    },
    AXIsProcessTrustedWithOptions: (value) => {
      assert.deepEqual(JSON.parse(JSON.stringify(value.value)), {
        AXTrustedCheckOptionPrompt: true,
      })

      state.requests.push('accessibility')

      state.accessibility = Boolean(state.grantOnRequest)
    },
    IsSecureEventInputEnabled: () => state.secureInput,
    NSThread: { sleepForTimeInterval: () => state.afterSleep?.(state) },
    NSFileManager: {
      defaultManager: {
        fileExistsAtPath: (path) => state.files.has(path),
        removeItemAtPathError: (path) => state.files.delete(path),
        attributesOfItemAtPathError: () => ({
          objectForKey: () => ({ timeIntervalSinceNow: -1 }),
        }),
      },
    },
    NSApplication: { sharedApplication: { setActivationPolicy: () => {} } },
    NSColor: {
      clearColor: {},
      whiteColor: 'white',
      colorWithCalibratedRedGreenBlueAlpha: (red, green, blue, alpha) => ({
        red,
        green,
        blue,
        alpha,
      }),
    },
    NSFont: {
      systemFontOfSize: (size) => ({ size }),
      systemFontOfSizeWeight: (size, weight) => ({ size, weight }),
    },
    NSFontAttributeName: 'font',
    NSForegroundColorAttributeName: 'color',
    NSMutableDictionary: {
      alloc: {
        /** Create independent text attributes for each native drawing role. */
        get init() {
          return {
            values: {},
            /** 保存测试绘图属性。
             * @param value 属性值。
             * @param key 属性名称。
             */
            setObjectForKey(value, key) {
              this.values[key] = value
            },
          }
        },
      },
    },
    NSBezierPath: {
      bezierPathWithRect: () => ({}),
      bezierPathWithRoundedRectXRadiusYRadius: () => ({}),
    },
    NSRunLoop: {
      currentRunLoop: { runUntilDate: () => state.afterPump?.(state) },
    },
    NSDate: { dateWithTimeIntervalSinceNow: (value) => value },
    NSEvent: {
      addGlobalMonitorForEventsMatchingMaskHandler: (_mask, handler) => {
        state.monitor = handler

        return box('monitor')
      },
      removeMonitor: () => {
        state.monitorsRemoved++
      },
    },
    CGEventGetIntegerValueField: (event, field) => event[field] || 0,
    NSPanel: {
      alloc: {
        initWithContentRectStyleMaskBackingDefer: (frame, style) => {
          const panel = {
            frame,
            style,
            visible: false,
            closed: false,
            /** 模拟不激活应用的显示方法。 */
            get orderFrontRegardless() {
              this.visible = true

              return undefined
            },
            orderOut: () => {
              panel.visible = false
            },
            /** 模拟原生窗口关闭及资源回收。 */
            get close() {
              this.closed = true

              this.visible = false

              return undefined
            },
          }

          state.panels.push(panel)

          return panel
        },
      },
    },
    NSAlert: {
      alloc: {
        /** 记录意外出现的恢复弹窗，默认拒绝以暴露回归。 */
        get init() {
          const buttons = []

          return {
            addButtonWithTitle: (title) => buttons.push({ title }),
            buttons: { objectAtIndex: (index) => buttons[index] },
            /** 只记录本机确认结果，不发送任何合成输入。 */
            get runModal() {
              state.resumePrompts = (state.resumePrompts || 0) + 1

              return state.resumeAllowed ? 1000 : 1001
            },
          }
        },
      },
    },
    NSFileHandle: {
      fileHandleWithStandardInput: {
        /** 返回本次测试传入的标准输入。 */
        get readDataToEndOfFile() {
          return input
        },
      },
    },
    NSString: { alloc: { initWithDataEncoding: (value) => box(value) } },
    NSProcessInfo: {
      processInfo: {
        environment: { objectForKey: () => box('/private/isolated-capture') },
        processIdentifier: state.pid,
      },
    },
    NSGraphicsContext: { graphicsContextWithBitmapImageRep: () => ({}) },
    NSMakeRect: (x, y, width, height) => ({
      origin: { x, y },
      size: { width, height },
    }),
    NSImage: {
      alloc: {
        initWithContentsOfFile: () => ({
          isNil: () => false,
          drawInRectFromRectOperationFraction: () => {},
        }),
      },
    },
    NSBitmapImageRep: {
      alloc: {
        initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel:
          (_planes, width, height) => {
            state.bitmapSize = { width, height }

            return { representationUsingTypeProperties: () => box('jpeg') }
          },
      },
    },
    NSPipe: {
      /** 为每个原生命令创建独立输出管道替身。 */
      get pipe() {
        return {}
      },
    },
    NSTask: {
      alloc: {
        /** 创建记录截图命令的独立任务替身。 */
        get init() {
          return {
            /** 记录实际驱动提交的截图命令与参数。 */
            get launch() {
              assert.ok(
                state.panels.every((panel) => !panel.visible),
                '系统截图不能拍到提示层',
              )

              state.tasks.push({
                program: this.launchPath,
                args: [...this.arguments],
              })

              return undefined
            },
            terminationStatus: state.captureFailure ? 1 : 0,
          }
        },
      },
    },
    CGEventSourceCreate: () => ({ source: true }),
    CGEventCreateMouseEvent: (_source, type, point, button) =>
      event(type, { point: { ...point }, button }),
    CGEventCreateKeyboardEvent: (_source, key, down) =>
      event('key', { key, down, pid: state.pid }),
    CGEventCreateScrollWheelEvent: (_source, _unit, _count, delta) =>
      event('scroll', { delta }),
    CGEventSetFlags: (value, flags) => {
      value.flags = flags
    },
    CGEventSetIntegerValueField: (value, field, count) => {
      value[field] = count
    },
    CGEventKeyboardSetUnicodeString: (value, length, bytes) => {
      value.text = Buffer.from(bytes).toString('utf16le')

      assert.equal(value.text.length, length)
    },
    CGEventPost: (_tap, value) => {
      state.events.push({ ...value })

      state.afterEvent?.(state, value)
    },
    CFRelease: (value) => state.released.push(value),
    flock: (_fd, operation) => {
      if (operation === 8) {
        state.unlocks++
      }

      return state.busy && operation === 6 ? -1 : 0
    },
    kCGHIDEventTap: 0,
    kCGEventSourceUnixProcessID: 'pid',
    kCGEventSourceUserData: 'userData',
    kCGMouseEventClickState: 'clicks',
    kCGEventSourceStatePrivate: -1,
    kCGEventMouseMoved: 'move',
    kCGEventLeftMouseDown: 'leftDown',
    kCGEventLeftMouseUp: 'leftUp',
    kCGEventLeftMouseDragged: 'drag',
    kCGEventRightMouseDown: 'rightDown',
    kCGEventRightMouseUp: 'rightUp',
    kCGEventOtherMouseDown: 'middleDown',
    kCGEventOtherMouseUp: 'middleUp',
  })

  Object.defineProperty(native, 'NSScreen', {
    get: () => ({
      screens: {
        count: state.screens.length,
        objectAtIndex: (index) => ({ frame: state.screens[index] }),
      },
    }),
  })
  const captureFunctions = {
    CGPreflightScreenCaptureAccess: native.CGPreflightScreenCaptureAccess,
    CGRequestScreenCaptureAccess: native.CGRequestScreenCaptureAccess,
  }

  if (options.missingCaptureMetadata) {
    delete native.CGPreflightScreenCaptureAccess

    delete native.CGRequestScreenCaptureAccess
  }
  const context = createContext({
    $: native,
    ObjC: {
      import: () => {},
      bindFunction: (name, signature) => {
        if (Object.hasOwn(captureFunctions, name)) {
          assert.deepEqual(JSON.parse(JSON.stringify(signature)), ['bool', []])

          if (options.missingCaptureApi) {
            throw new Error('symbol not found')
          }

          native[name] = captureFunctions[name]
        }
      },
      unwrap: (value) => value?.value,
      deepUnwrap: (value) => value.value,
      registerSubclass: ({ name }) => {
        native[name] = {
          alloc: { initWithFrame: (frame) => ({ bounds: frame }) },
        }
      },
    },
    Date: {
      now: () => {
        clock += 1000

        return clock
      },
    },
  })

  new Script(source).runInContext(context)

  return {
    state,
    paint: (width) =>
      context.paintActivity({ size: { width, height: 64 } }, true),
    run: (action) => {
      input = JSON.stringify({
        ...action,
        _control: {
          stopFile: '/private/isolated-capture/stop',
          ...action._control,
        },
      })

      return JSON.parse(context.run())
    },
  }
}

test('JXA 未暴露屏幕录制 C 函数时显式绑定，截图和权限拒绝均保持真实结果', () => {
  const allowed = fixture({ missingCaptureMetadata: true })

  assert.equal(allowed.run({ action: 'screenshot' }).ok, true)
  const denied = fixture({
    missingCaptureMetadata: true,
    screenRecording: false,
  })

  assert.equal(
    denied.run({ action: 'screenshot' }).errorCode,
    'macos_screen_recording_required',
  )

  assert.deepEqual(denied.state.requests, ['screenRecording'])

  assert.deepEqual(denied.state.tasks, [])
  const unsupported = fixture({
    missingCaptureMetadata: true,
    missingCaptureApi: true,
  })

  assert.equal(
    unsupported.run({ action: 'screenshot' }).errorCode,
    'macos_screen_capture_api_unavailable',
  )

  assert.deepEqual(unsupported.state.tasks, [])
})

test('macOS 首次缺少权限时调出对应系统弹窗，拒绝后不截图、不输入、不伪造成功', () => {
  for (const grantOnRequest of [false, true]) {
    const screen = fixture({ screenRecording: false, grantOnRequest })
    const result = screen.run({ action: 'screenshot' })

    assert.equal(result.ok, false)

    assert.equal(result.errorCode, 'macos_screen_recording_required')

    assert.match(result.error, new RegExp('系统弹窗'))

    assert.equal(result.permissions.screenRecording, grantOnRequest)

    assert.deepEqual(screen.state.requests, ['screenRecording'])

    assert.deepEqual(screen.state.tasks, [])

    assert.deepEqual(screen.state.events, [])

    assert.equal(screen.state.unlocks, 1)
  }
  const accessibility = fixture({ accessibility: false })

  assert.equal(
    accessibility.run({ action: 'click', x: 1, y: 1 }).errorCode,
    'macos_accessibility_required',
  )

  assert.deepEqual(accessibility.state.requests, ['accessibility'])

  assert.deepEqual(accessibility.state.events, [])
})

test('紧凑提示保留风险提醒，Esc 键帽和停止提示在宽窄屏均独立可读', () => {
  for (const width of [220, 288, 356]) {
    const f = fixture()

    f.paint(width)

    assert.deepEqual(
      f.state.drawnText.map((entry) => entry.text),
      ['AI 正在操作电脑', 'AI 可能出错，请留意屏幕', '按', 'Esc', '停止'],
    )

    for (const entry of f.state.drawnText) {
      assert.ok(entry.rect.origin.x >= 0 && entry.rect.origin.y >= 0)

      assert.ok(entry.rect.origin.x + entry.rect.size.width <= width)

      assert.ok(entry.rect.origin.y + entry.rect.size.height <= 64)

      assert.ok(entry.attributes.font.size >= 11)
    }
    const [title, notice, press, key, stop] = f.state.drawnText

    assert.ok(title.rect.origin.x + title.rect.size.width < press.rect.origin.x)

    assert.ok(
      notice.rect.origin.x + notice.rect.size.width < press.rect.origin.x,
    )

    assert.ok(press.rect.origin.x + press.rect.size.width <= key.rect.origin.x)

    assert.ok(key.rect.origin.x + key.rect.size.width <= stop.rect.origin.x)

    assert.notDeepEqual(key.attributes.color, stop.attributes.color)
  }
})

test('全局 Esc 请求辅助功能授权；Retina 截图尺寸与原生桌面坐标保持对应', () => {
  const missing = fixture({ accessibility: false })

  assert.equal(
    missing.run({ action: 'screenshot' }).errorCode,
    'macos_accessibility_required',
  )

  assert.deepEqual(missing.state.requests, ['accessibility'])
  const f = fixture({
    accessibility: true,
    session: { kCGSSessionOnConsoleKey: 1, kCGSessionLoginDoneKey: 1 },
  })
  const result = f.run({ action: 'screenshot' })

  assert.equal(result.ok, true, result.error)

  assert.equal(result.width, 1600)

  assert.equal(result.height, 900)

  assert.deepEqual(f.state.bitmapSize, { width: 1600, height: 900 })

  assert.deepEqual(f.state.requests, [])

  assert.deepEqual(f.state.tasks[0], {
    program: '/usr/sbin/screencapture',
    args: [
      '-x',
      '-t',
      'png',
      '-R',
      '0,0,2560,1440',
      '/private/isolated-capture/screen.png',
    ],
  })
})

test('负坐标副屏、上下排列与显示器空隙正确映射；越界拖动先校验再按下', () => {
  const screens = [
    { origin: { x: 0, y: 0 }, size: { width: 1440, height: 900 } },
    { origin: { x: -1280, y: 400 }, size: { width: 1280, height: 1024 } },
  ]
  const f = fixture({ screens })
  const result = f.run({
    action: 'click',
    x: 100,
    y: 100,
    button: 'right',
    clicks: 2,
  })

  assert.equal(result.ok, true)

  assert.deepEqual(
    f.state.events.map((event) => event.type),
    ['rightDown', 'rightUp', 'rightDown', 'rightUp'],
  )

  assert.deepEqual(
    f.state.events.map((event) => event.clicks),
    [1, 1, 2, 2],
  )

  assert.equal(f.state.events[0].point.x, -1110)

  assert.ok(f.state.events[0].point.y < 0)

  for (const action of [
    { action: 'click', x: 5, y: result.height - 1 },
    { action: 'drag', x: 100, y: 100, toX: result.width, toY: 100 },
  ]) {
    const invalid = fixture({ screens })

    assert.equal(invalid.run(action).errorCode, 'invalid_coordinates')

    assert.deepEqual(invalid.state.events, [])
  }
})

test('中文和 emoji 使用完整 Unicode 字符，换行与 Tab 使用原生按键，事件成对释放', () => {
  const f = fixture()
  const result = f.run({ action: 'type', text: '中文😀\r\n\t' })

  assert.equal(result.ok, true)

  assert.deepEqual(
    f.state.events
      .filter((event) => event.down)
      .map((event) => event.text || event.key),
    ['中', '文', '😀', 36, 48],
  )

  assert.equal(f.state.events.length, 10)

  assert.equal(
    f.state.released.filter((value) => value.type === 'key' || value.source)
      .length,
    11,
  )

  assert.deepEqual(
    f.state.events.map((event) => event.down),
    [true, false, true, false, true, false, true, false, true, false],
  )
})

test('Command 与 Control 保留各自含义，重复别名和 WIN 在按下前拒绝', () => {
  for (const [modifier, code, flags] of [
    ['CMD', 55, 1048576],
    ['CTRL', 59, 262144],
    ['OPTION', 58, 524288],
  ]) {
    const f = fixture()

    assert.equal(f.run({ action: 'key', keys: [modifier, 'A'] }).ok, true)

    assert.deepEqual(
      f.state.events.map((event) => [event.key, event.down, event.flags]),
      [
        [code, true, flags],
        [0, true, flags],
        [0, false, 0],
        [code, false, 0],
      ],
    )
  }

  for (const keys of [
    ['CMD', 'COMMAND'],
    ['ALT', 'OPTION'],
    ['WIN', 'A'],
  ]) {
    const f = fixture()

    assert.equal(f.run({ action: 'key', keys }).errorCode, 'unsupported_key')

    assert.deepEqual(f.state.events, [])
  }
})

test('锁屏、无交互会话、安全输入和桌面互斥占用不发出输入', () => {
  for (const [options, code] of [
    [{ session: null }, 'macos_desktop_unavailable'],
    [
      { session: { kCGSSessionOnConsoleKey: false } },
      'macos_desktop_unavailable',
    ],
    [
      {
        session: {
          kCGSSessionOnConsoleKey: true,
          kCGSessionLoginDoneKey: false,
        },
      },
      'macos_desktop_unavailable',
    ],
    [
      {
        session: {
          kCGSSessionOnConsoleKey: true,
          CGSSessionScreenIsLocked: true,
        },
      },
      'macos_desktop_locked',
    ],
    [
      { session: { kCGSSessionOnConsoleKey: 1, CGSSessionScreenIsLocked: 1 } },
      'macos_desktop_locked',
    ],
    [{ secureInput: true }, 'macos_secure_input'],
    [{ busy: true }, 'desktop_busy'],
  ]) {
    const f = fixture(options)

    assert.equal(f.run({ action: 'type', text: '不能输入' }).errorCode, code)

    assert.deepEqual(f.state.events, [])
  }
})

test('拖动和组合键执行中权限撤销时释放已按下的输入，且不再次弹权限窗口', () => {
  for (const action of [
    { action: 'drag', x: 10, y: 10, toX: 200, toY: 200 },
    { action: 'key', keys: ['CMD', 'A'] },
  ]) {
    const f = fixture({
      afterEvent: (state) => {
        state.accessibility = false
      },
    })
    const result = f.run(action)

    assert.equal(result.ok, false)

    assert.equal(result.errorCode, 'macos_accessibility_required')

    assert.equal(f.state.events.length, 2)

    assert.ok(
      f.state.events[1].type === 'leftUp' || f.state.events[1].down === false,
    )

    assert.deepEqual(f.state.requests, [])

    assert.equal(f.state.unlocks, 1)
  }
})

test('正常移动、滚动与拖动返回截图，显示器变化及截图失败返回实际错误', () => {
  for (const action of [
    { action: 'move', x: 100, y: 100 },
    { action: 'scroll', x: 100, y: 100, delta: -2 },
    { action: 'drag', x: 10, y: 10, toX: 200, toY: 200 },
  ]) {
    const f = fixture()

    assert.equal(f.run(action).ok, true)

    assert.ok(f.state.events.length > 0)

    assert.equal(f.state.unlocks, 1)
  }
  const changed = fixture({
    afterEvent: (state) => {
      state.screens = [
        { origin: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
      ]
    },
  })

  assert.equal(
    changed.run({ action: 'move', x: 10, y: 10 }).errorCode,
    'desktop_layout_changed',
  )
  const failed = fixture({ captureFailure: true })

  assert.equal(
    failed.run({ action: 'screenshot' }).errorCode,
    'macos_capture_failed',
  )

  assert.equal(failed.state.unlocks, 1)
})

test('物理 Esc 中断拖动并释放鼠标，停止状态跨调用保留；合成 Esc 不冒充本机停止', () => {
  const stopped = fixture({
    afterPump: (state) => {
      if (state.events.some((event) => event.type === 'leftDown')) {
        state.monitor({ keyCode: 53, CGEvent: { pid: 0 } })
      }
    },
  })
  const result = stopped.run({
    action: 'drag',
    x: 10,
    y: 10,
    toX: 200,
    toY: 200,
  })

  assert.equal(result.errorCode, 'computer_use_cancelled')

  assert.equal(stopped.state.events.at(-1).type, 'leftUp')

  assert.ok(stopped.state.files.has('/private/isolated-capture/stop'))

  assert.equal(stopped.state.tasks.length, 0)

  assert.equal(stopped.state.monitorsRemoved, 1)

  assert.ok(stopped.state.panels.every((panel) => panel.closed))

  const previousCount = stopped.state.events.length

  assert.equal(
    stopped.run({ action: 'click', x: 10, y: 10 }).errorCode,
    'computer_use_cancelled',
  )

  assert.equal(stopped.state.events.length, previousCount)

  const injected = fixture({
    afterEvent: (state, event) => {
      if (event.type === 'key' && event.key === 53 && event.down) {
        state.monitor?.({ keyCode: 53, CGEvent: event })
      }
    },
  })

  assert.equal(injected.run({ action: 'key', keys: ['ESC'] }).ok, true)

  assert.equal(injected.state.files.size, 0)
})

test('独立操作进程发送 Esc 不停止提示层，随后本机 Esc 仍停止并阻止后续输入', () => {
  const worker = fixture({ pid: 54321 })

  assert.equal(worker.run({ action: 'key', keys: ['ESC'] }).ok, true)
  const escape = worker.state.events.find(
    (event) => event.key === 53 && event.down,
  )

  assert.equal(escape.pid, 54321)
  const indicator = fixture({
    afterPump: (state) => state.monitor?.({ keyCode: 53, CGEvent: escape }),
  })

  assert.equal(indicator.run({ action: 'screenshot' }).ok, true)

  assert.equal(indicator.state.files.size, 0)

  indicator.state.afterPump = (state) =>
    state.monitor?.({ keyCode: 53, CGEvent: { pid: 0 } })

  assert.equal(
    indicator.run({ action: 'screenshot' }).errorCode,
    'computer_use_cancelled',
  )

  assert.equal(
    indicator.run({ action: 'click', x: 10, y: 10 }).errorCode,
    'computer_use_cancelled',
  )

  assert.equal(indicator.state.events.length, 0)
})

test('正常操作和明确恢复无需确认弹窗；被动提示覆盖多屏并在截图和异常时清理', () => {
  const f = fixture({ files: new Set(['/private/isolated-capture/stop']) })

  assert.equal(
    f.run({ action: 'screenshot' }).errorCode,
    'computer_use_cancelled',
  )

  assert.ok(f.state.files.has('/private/isolated-capture/stop'))

  assert.equal(f.run({ action: 'resume' }).ok, true)

  assert.equal(f.state.resumePrompts || 0, 0)

  assert.equal(f.state.files.size, 0)

  assert.equal(f.state.events.length, 0)

  assert.equal(f.run({ action: 'screenshot' }).ok, true)

  assert.equal(f.run({ action: 'resume' }).ok, true)

  assert.equal(f.state.resumePrompts || 0, 0)

  assert.equal(f.state.files.size, 0)

  const multi = fixture({
    screens: [
      { origin: { x: 0, y: 0 }, size: { width: 2560, height: 1440 } },
      { origin: { x: -1280, y: 400 }, size: { width: 1280, height: 1024 } },
    ],
  })

  assert.equal(multi.run({ action: 'screenshot' }).ok, true)

  assert.equal(multi.state.panels.length, 3)
  const [primary, banner, secondary] = multi.state.panels

  assert.equal(primary.frame.origin.x, 0)

  assert.equal(secondary.frame.origin.x, -1280)

  assert.equal(banner.frame.origin.x + banner.frame.size.width / 2, 1280)

  assert.equal(banner.alphaValue, 0.98, '提示文字不随边缘光晕闪烁')

  for (const panel of multi.state.panels) {
    assert.equal(panel.style, 128)

    assert.equal(panel.ignoresMouseEvents, true)

    assert.equal(panel.sharingType, 0)

    assert.equal(panel.closed, true)
  }

  const failed = fixture({ captureFailure: true })

  assert.equal(
    failed.run({ action: 'screenshot' }).errorCode,
    'macos_capture_failed',
  )

  assert.ok(
    failed.state.panels.every((panel) => panel.closed && !panel.visible),
  )

  assert.equal(failed.state.monitorsRemoved, 1)
})

test('任务提示在步骤间持续运行，亮度不变；释放任务或空闲时 Esc 都能清理', () => {
  const lease = '/private/isolated-capture/indicator'
  let pumps = 0
  const f = fixture({
    files: new Set([lease]),
    afterPump: (state) => {
      if (++pumps === 4) {
        assert.ok(state.panels.every((panel) => panel.visible && !panel.closed))

        assert.equal(state.panels[0].alphaValue, 0.94)

        state.files.delete(lease)
      }
    },
  })

  assert.equal(
    f.run({
      action: 'screenshot',
      _control: { indicatorOnly: true, indicatorLease: lease },
    }).indicatorClosed,
    true,
  )

  assert.equal(pumps, 4)

  assert.ok(f.state.panels.every((panel) => panel.closed))

  assert.equal(f.state.tasks.length, 0)

  const stopped = fixture({
    files: new Set([lease]),
    afterPump: (state) => state.monitor?.({ keyCode: 53, CGEvent: { pid: 0 } }),
  })

  assert.equal(
    stopped.run({
      action: 'screenshot',
      _control: { indicatorOnly: true, indicatorLease: lease },
    }).errorCode,
    'computer_use_cancelled',
  )

  assert.ok(stopped.state.files.has('/private/isolated-capture/stop'))

  assert.ok(stopped.state.panels.every((panel) => panel.closed))
})

test('共享提示层截图只暂时隐藏，步骤结束不销毁；Esc 或提示层退出后禁止输入', () => {
  const lease = '/private/isolated-capture/indicator'
  const f = fixture({
    files: new Set([lease, lease + '.ready']),
    afterSleep: (state) => {
      if (state.files.has(lease + '.hide')) {
        state.files.add(lease + '.hidden')
      } else {
        state.files.delete(lease + '.hidden')
      }
    },
  })
  const action = { action: 'screenshot', _control: { indicatorLease: lease } }

  assert.equal(f.run(action).ok, true)

  assert.equal(f.run(action).ok, true)

  assert.ok(f.state.files.has(lease))

  assert.ok(f.state.files.has(lease + '.ready'))

  assert.equal(f.state.files.has(lease + '.hide'), false)

  assert.equal(f.state.panels.length, 0, '每步不再创建第二套提示层')

  f.state.files.add('/private/isolated-capture/stop')

  assert.equal(
    f.run({ ...action, action: 'click', x: 1, y: 1 }).errorCode,
    'computer_use_cancelled',
  )

  assert.equal(f.state.events.length, 0)

  f.state.files.delete('/private/isolated-capture/stop')

  f.state.files.delete(lease)

  assert.equal(
    f.run({ ...action, action: 'click', x: 1, y: 1 }).errorCode,
    'computer_ui_failed',
  )
})
