import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import test from 'node:test'

const source = readFileSync(
  new URL('../desktop-pet/macos.jxa', import.meta.url),
  'utf8',
)
const left = {
  frame: { origin: { x: -1280, y: -120 }, size: { width: 1280, height: 900 } },
  visibleFrame: {
    origin: { x: -1280, y: -80 },
    size: { width: 1280, height: 830 },
  },
}
const right = {
  frame: { origin: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
  visibleFrame: { origin: { x: 0, y: 0 }, size: { width: 1920, height: 1056 } },
}
const screens = [left, right]
const geometry = runInNewContext(
  source + '\n;({ clampMacPetOrigin, macPetDragScreen })',
  {
    ObjC: {
      import: () => {},
      bindFunction: () => {},
    },
    $: {
      NSMakePoint: (x, y) => ({ x, y }),
      NSScreen: {
        screens: { count: screens.length, objectAtIndex: (i) => screens[i] },
      },
    },
  },
)

test('macOS 桌宠四档尺寸在四角都留在工作区，移向屏内立即离开边界', () => {
  for (const ratio of [0.75, 1, 1.25, 1.5]) {
    const size = { width: 136 * ratio, height: 152 * ratio }
    const work = left.visibleFrame

    for (const x of [-1600, 120]) {
      for (const y of [-220, 960]) {
        const origin = geometry.clampMacPetOrigin(x, y, size, work)

        assert.equal(origin.x, x < 0 ? -1280 : -size.width)

        assert.equal(origin.y, y < 0 ? -80 : 750 - size.height)

        const inward = geometry.clampMacPetOrigin(
          origin.x + (x < 0 ? 1 : -1),
          origin.y + (y < 0 ? 1 : -1),
          size,
          work,
        )

        assert.equal(Math.abs(inward.x - origin.x), 1)

        assert.equal(Math.abs(inward.y - origin.y), 1)
      }
    }
  }
})

test('macOS 按指针所在屏幕切换，菜单栏和程序坞仍属于该屏幕', () => {
  assert.equal(geometry.macPetDragScreen({ x: -4, y: -100 }, right), left)

  assert.equal(geometry.macPetDragScreen({ x: 0, y: 1070 }, left), right)

  assert.equal(geometry.macPetDragScreen({ x: -10, y: 1100 }, right), right)
})

test('macOS 桌宠在双击松手或菜单打开时发送工作台请求，拖动和连点不重复发送', () => {
  let methods
  let selectMenu
  let now = 10000
  let requests = 0
  let moves = 0
  const event = { mouseLocation: { x: 10, y: 10 } }
  const stop = new Error('Pointer and menu initialized')
  const screen = { ...right, isNil: () => false }
  const panel = {
    screen,
    frame: { origin: { x: 50, y: 50 }, size: { width: 136, height: 152 } },
    setFrameOrigin: () => moves++,
  }
  const view = { addSubview: () => {} }
  const fixtures = {
    '/config/desktop-pet-settings.json': { enabled: true },
    '/assets/motions.json': { stretch: { seconds: 1.35 } },
    '/assets/faces.json': {},
    '/assets/accessories.json': { pillow: {} },
  }
  const native = Object.assign(() => null, {
    NSString: {
      stringWithContentsOfFileEncodingError: (path) =>
        JSON.stringify(fixtures[path] ?? null),
    },
    flock: () => 0,
    NSFileHandle: {
      fileHandleForUpdatingAtPath: () => ({ isNil: () => false }),
    },
    NSApplication: { sharedApplication: { setActivationPolicy: () => {} } },
    NSColor: { clearColor: {} },
    NSScreen: {
      mainScreen: screen,
      screens: { count: 1, objectAtIndex: () => screen },
    },
    NSPanel: {
      alloc: { initWithContentRectStyleMaskBackingDefer: () => panel },
    },
    NSMakeRect: () => ({}),
    NSMakePoint: (x, y) => ({ x, y }),
    NSEvent: event,
    CodeRDesktopPetDragView: { alloc: { initWithFrame: () => view } },
    NSUUID: { UUID: { UUIDString: null } },
  })

  Object.defineProperty(native.NSUUID.UUID, 'UUIDString', {
    get: () => String(++requests),
  })
  const run = runInNewContext(source + '\nrun', {
    $: native,
    Date: { now: () => now },
    ObjC: {
      import: () => {},
      bindFunction: () => {},
      unwrap: (value) => value,
      registerSubclass: (type) => {
        methods = type.methods
      },
    },
    createMacPetMenu: (_, callback) => {
      selectMenu = callback
    },
    createMacAccessory: () => {
      throw stop
    },
  })

  assert.throws(
    () => run(['/config', '/assets']),
    (error) => error === stop,
  )

  const down = methods['mouseDown:'].implementation
  const drag = methods['mouseDragged:'].implementation
  const up = methods['mouseUp:'].implementation

  down({ clickCount: 1 })

  up()

  assert.equal(requests, 0)

  down({ clickCount: 2 })

  event.mouseLocation = { x: 11, y: 10 }

  drag()

  assert.equal(requests, 0)

  up()

  assert.equal(requests, 1)

  assert.equal(moves, 0)

  selectMenu('workspace')

  assert.equal(requests, 1)

  now += 7000

  down({ clickCount: 1 })

  up()

  down({ clickCount: 2 })

  event.mouseLocation = { x: 25, y: 10 }

  drag()

  up()

  assert.equal(moves, 1)

  assert.equal(requests, 1)

  selectMenu('workspace')

  assert.equal(requests, 2)
})

test('macOS 桌宠每 30 秒检查一次网络，短暂切换不提示，IPv6 恢复后清除提示', () => {
  let network = {}
  let sessions = 0
  let reads = 0
  let releases = 0
  const native = Object.assign((value) => value, {
    SCDynamicStoreCreate: () => {
      sessions++

      return { isNil: () => false }
    },
    SCDynamicStoreCopyMultiple: () => {
      reads++

      return { isNil: () => false }
    },
    CFRelease: () => releases++,
  })
  const update = runInNewContext(source + '\nupdateMacPetNetwork', {
    $: native,
    ObjC: {
      import: () => {},
      bindFunction: () => {},
      deepUnwrap: () => network,
    },
  })
  const state = { nextSampleAt: 0, misses: 0, offline: false }

  assert.equal(update(state, 0), false)

  assert.equal(update(state, 29999), false)

  assert.equal(reads, 1)

  network = { 'State:/Network/Global/IPv4': { PrimaryInterface: 'en0' } }

  assert.equal(update(state, 30000), false)

  network = {}

  assert.equal(update(state, 60000), false)

  assert.equal(update(state, 90000), true)

  assert.equal(state.offline, true)

  network = { 'State:/Network/Global/IPv6': { PrimaryInterface: 'en0' } }

  assert.equal(update(state, 120000), true)

  assert.equal(state.offline, false)

  assert.equal(reads, 5)

  assert.equal(sessions, 1)

  assert.equal(releases, reads)
})

test('macOS 桌宠菜单按待处理数量调整高度，贴边时整块留在当前屏幕', () => {
  const menuSource = readFileSync(
    new URL('../desktop-pet/macos-menu.jxa', import.meta.url),
    'utf8',
  )
  const items = JSON.parse(
    readFileSync(new URL('../desktop-pet/menu.json', import.meta.url), 'utf8'),
  )
  const layout = runInNewContext(menuSource + '\nmacPetMenuLayout', {
    clampMacPetOrigin: geometry.clampMacPetOrigin,
  })
  const corner = { x: -1, y: -79 }
  const work = left.visibleFrame
  const waiting = layout(items, 4, corner, work)
  const idle = layout(items, 0, corner, work)

  assert.equal(waiting.x + waiting.width, 0)

  assert.equal(waiting.y, -80)

  assert.equal(waiting.height - idle.height, 38)

  assert.deepEqual(
    Array.from(waiting.rows, ({ item }) => item.id),
    ['pending', 'workspace', 'knowledge', 'toggleTop', 'settings', 'hide'],
  )

  assert.deepEqual(
    Array.from(idle.rows, ({ item }) => item.id),
    ['workspace', 'knowledge', 'toggleTop', 'settings', 'hide'],
  )
})
