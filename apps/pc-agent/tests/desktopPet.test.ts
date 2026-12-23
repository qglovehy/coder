import assert from 'node:assert/strict'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  desktopPetCharging,
  desktopPetEnergyColor,
  desktopPetPoses,
  validDesktopPetName,
} from '@coder/protocol/desktopPet'
import { DesktopPet } from '../src/desktopPet/DesktopPet'
import { DesktopPetActivity } from '../src/desktopPet/DesktopPetActivity'
import { DesktopPetScene } from '../src/desktopPet/DesktopPetScene'
import { DesktopPetUpload } from '../src/desktopPet/DesktopPetUpload'
import { readPetSkin } from '../src/desktopPet/skinArchive.mjs'
import { saveDesktopPetSample } from '../src/desktopPet/sample'
import { retirePreviousDesktopPets } from '../src/desktopPet/launcher'

const original = readFileSync(
  new URL('../../../scripts/desktop-pet/xiaoma.png', import.meta.url),
)
const require = createRequire(import.meta.url)

test('历史迁移窗口清理保留当前实际数据目录，仅处理迁移记录中的原目录', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-pet-previous-'))
  const current = join(directory, '.coder')
  const previous = join(directory, 'old')
  const saved = process.env.CODER_CONFIG_DIR

  writeFileSync(
    directory + '.location.json',
    JSON.stringify({
      id: '12345678-1234-1234-1234-123456789012',
      target: current,
      previous: [previous, directory],
    }),
  )

  process.env.CODER_CONFIG_DIR = directory

  context.after(() => {
    if (saved === undefined) {
      delete process.env.CODER_CONFIG_DIR
    } else {
      process.env.CODER_CONFIG_DIR = saved
    }

    rmSync(directory + '.location.json', { force: true })

    rmSync(directory, { recursive: true, force: true })
  })
  const calls: string[][] = []

  await retirePreviousDesktopPets(directory, async (_workspace, retired) => {
    calls.push(retired)
  })

  assert.deepEqual(calls, [[previous]])
})

test('启动宠物等待旧迁移窗口退出，清理期间关闭代理不会迟到启动窗口', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-pet-retirement-'))
  let finish!: () => void
  let launched = 0
  const pet = new DesktopPet(
    directory,
    async () => {
      launched++
    },
    undefined,
    undefined,
    undefined,
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
  )

  context.after(() => {
    pet.close()

    rmSync(directory, { recursive: true, force: true })
  })

  writeFileSync(
    join(directory, 'desktop-pet-settings.json'),
    JSON.stringify({ enabled: true }),
  )

  pet.start()

  assert.equal(launched, 0)

  pet.close()

  finish()

  await delay(20)

  assert.equal(launched, 0)
})

test('胸口核心使用真实电量区间，并在读数不可用时恢复为灰蓝', () => {
  const cases = new Map([
    [0, '#FF5660'],
    [20, '#FF8C56'],
    [45, '#FFD66B'],
    [70, '#9FEF92'],
    [74, '#98EF9D'],
    [75, '#97F09F'],
    [100, '#6DF2E1'],
    [101, '#70839C'],
  ])

  for (const [percent, color] of cases) {
    assert.equal(desktopPetEnergyColor({ status: 'available', percent }), color)
  }

  assert.equal(
    desktopPetEnergyColor({ status: 'error', percent: 90 }),
    '#70839C',
  )

  assert.equal(
    desktopPetEnergyColor({ status: 'no-battery', percent: null }),
    '#70839C',
  )

  assert.equal(desktopPetEnergyColor(null), '#70839C')

  assert.equal(
    desktopPetCharging({ status: 'available', charging: true }),
    true,
  )

  assert.equal(
    desktopPetCharging({ status: 'available', charging: false }),
    false,
  )

  assert.equal(desktopPetCharging({ status: 'unknown', charging: true }), false)
})

test('原生窗体和 3D 预览有完整状态资源，原生打开动作为一次性动作', () => {
  for (const file of ['motions.json', 'faces.json']) {
    const catalog = JSON.parse(
      readFileSync(
        new URL('../../../scripts/desktop-pet/' + file, import.meta.url),
        'utf8',
      ),
    )

    assert.deepEqual(
      Object.keys(catalog).sort(),
      [...desktopPetPoses, 'stretch'].sort(),
    )

    if (file === 'motions.json') {
      assert.equal(catalog.stretch.once, true)

      assert.ok(
        catalog.stretch.arms.left.angle.some((angle: number) => angle > 90),
      )

      assert.ok(
        catalog.stretch.arms.right.angle.some((angle: number) => angle < -90),
      )
    }
  }

  assert.equal(validDesktopPetName('码'.repeat(12)), true)

  assert.equal(validDesktopPetName('码'.repeat(13)), false)
})

/** Build an archive fixture with the requested PNG frame entries.
 * @param entries File names and contents in archive order.
 */
async function kit(entries: Record<string, Buffer | string>) {
  const archive = require('archiver')('zip')
  const chunks: Buffer[] = []
  const collected = new Promise<Buffer>((resolve, reject) => {
    archive.on('data', (chunk: Buffer) => chunks.push(chunk))

    archive.once('end', () => resolve(Buffer.concat(chunks)))

    archive.once('error', reject)
  })

  for (const [name, content] of Object.entries(entries)) {
    archive.append(content, { name })
  }

  await archive.finalize()

  return collected
}

test('并行任务、连续结果和内存迟滞共享一个状态投影', () => {
  const activity = new DesktopPetActivity()
  const scene = new DesktopPetScene()
  const now = Date.now()

  assert.equal(scene.resolve(activity, now).activity, 'idle')

  assert.equal(scene.resolve(activity, now + 90000).activity, 'resting')

  activity.observe('codex', 'turn.started', {
    threadId: 'a',
    turn: { id: '1' },
  })

  activity.observe('claude', 'turn.started', {
    threadId: 'a',
    turn: { id: '2' },
  })

  activity.observe('codex', 'thread.status', { threadId: 'a', running: true })

  assert.deepEqual(scene.resolve(activity, now), {
    activity: 'working',
    cue: 0,
    notice: '',
    runningCount: 2,
  })

  activity.observe('claude', 'input.request', { threadId: 'a', id: 'question' })

  activity.observe('claude', 'approval.request', {
    threadId: 'a',
    id: 'approval',
  })

  assert.deepEqual(
    [...activity.pendingThreads()],
    [{ provider: 'claude', threadId: 'a' }],
  )

  activity.observe('claude', 'approval.resolved', {
    threadId: 'a',
    id: 'approval',
  })

  assert.equal(scene.resolve(activity, now).activity, 'waiting')

  assert.equal(scene.resolve(activity, now).runningCount, 1)

  activity.observe('claude', 'input.resolved', {
    threadId: 'a',
    id: 'question',
  })

  assert.deepEqual([...activity.pendingThreads()], [])

  scene.observeMemory({ availableBytes: 10, totalBytes: 100 }, now)

  assert.deepEqual(scene.resolve(activity, now), {
    activity: 'tired',
    notice: 'memoryHigh',
    cue: 0,
    runningCount: 2,
  })

  scene.observeMemory({ availableBytes: 14, totalBytes: 100 }, now)

  assert.equal(scene.resolve(activity, now).activity, 'tired')
  const complete = { threadId: 'a', turn: { id: '1', status: 'completed' } }

  activity.observe('codex', 'turn.completed', complete)

  activity.observe('codex', 'turn.completed', complete)

  assert.equal(scene.resolve(activity, now).runningCount, 1)

  activity.observe('claude', 'turn.completed', {
    threadId: 'a',
    turn: { id: '2', status: 'failed' },
  })

  assert.deepEqual(scene.resolve(activity, now), {
    activity: 'happy',
    notice: 'memoryHigh',
    cue: 1,
    runningCount: 0,
  })

  assert.deepEqual(scene.resolve(activity, now + 1000), {
    activity: 'happy',
    notice: 'memoryHigh',
    cue: 1,
    runningCount: 0,
  })

  assert.equal(scene.resolve(activity, now + 2300).activity, 'sad')

  assert.equal(scene.resolve(activity, now + 4600).activity, 'tired')

  scene.observeMemory({ availableBytes: 16, totalBytes: 100 }, now + 4600)

  assert.equal(scene.resolve(activity, now + 4600).activity, 'idle')

  assert.equal(scene.resolve(activity, now + 94599).activity, 'idle')

  assert.equal(scene.resolve(activity, now + 94600).activity, 'resting')
})

test('分片上传隔离所有者并检查长度和顺序', () => {
  const transfer = new DesktopPetUpload()
  const owner = {}
  const stranger = {}
  const { id } = transfer.transfer(owner, {
    stage: 'begin',
    kind: 'png',
    name: 'C:\\fakepath\\装甲柴犬.PNG',
    size: 4,
  })

  assert.throws(
    () => transfer.transfer(stranger, { stage: 'finish', id }),
    new RegExp('失效'),
  )

  assert.throws(
    () => transfer.transfer(owner, { stage: 'finish', id }),
    new RegExp('不完整'),
  )

  assert.throws(
    () =>
      transfer.transfer(owner, {
        stage: 'chunk',
        id,
        offset: 3,
        data: 'AQIDBA==',
      }),
    new RegExp('不完整'),
  )

  transfer.transfer(owner, { stage: 'chunk', id, offset: 0, data: 'AQIDBA==' })

  assert.deepEqual(transfer.transfer(owner, { stage: 'finish', id }), {
    kind: 'png',
    name: '装甲柴犬',
    bytes: Buffer.from([1, 2, 3, 4]),
  })

  transfer.transfer(owner, { stage: 'begin', kind: 'zip', size: 1 })

  transfer.disconnect(owner)

  assert.ok(
    transfer.transfer(stranger, { stage: 'begin', kind: 'zip', size: 1 }).id,
  )
})

test('接受透明 PNG 和状态帧 ZIP，拒绝无待机帧或损坏的套件', async () => {
  const png = await readPetSkin('png', original)

  assert.deepEqual(png.tracks.get('idle'), [original])
  const archive = await kit({
    'idle/02.png': original,
    'idle/01.png': original,
    'tired.png': original,
    'punch/01.png': original,
    'manifest.json': '{"fps":12}',
  })
  const skin = await readPetSkin('zip', archive)

  assert.equal(skin.fps, 12)

  assert.equal(skin.tracks.get('idle')?.length, 2)

  assert.equal(skin.tracks.get('tired')?.length, 1)

  assert.equal(skin.tracks.has('punch'), false)

  await assert.rejects(
    readPetSkin('zip', await kit({ 'working.png': original })),
    new RegExp('待机帧'),
  )

  await assert.rejects(
    readPetSkin('zip', await kit({ 'unrelated.png': original })),
    new RegExp('不支持'),
  )

  await assert.rejects(
    readPetSkin('png', original.subarray(0, original.length - 7)),
    new RegExp('完整'),
  )
})

test('桌宠设置默认置顶且能关闭，换肤失败保留已安装形象', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-pet-tests-'))

  context.after(() => {
    assert.equal(directory.startsWith(join(tmpdir(), 'coder-pet-tests-')), true)

    rmSync(directory, { recursive: true, force: true })
  })
  let launches = 0
  const pet = new DesktopPet(directory, async () => {
    launches++
    const settings = JSON.parse(
      readFileSync(join(directory, 'desktop-pet-settings.json'), 'utf8'),
    )

    writeFileSync(
      join(directory, 'desktop-pet-window.json'),
      JSON.stringify({
        revision: settings.revision,
        at: Date.now(),
      }),
    )
  })

  assert.equal(pet.status().enabled, true)

  assert.equal(pet.status().layer, 'top')

  writeFileSync(
    join(directory, 'desktop-pet-settings.json'),
    JSON.stringify({ completionEffect: 'glass' }),
  )

  assert.equal('completionEffect' in pet.status(), false)

  const updated = await pet.configure({
    enabled: true,
    opacity: 70,
    glowColor: '#fd84b5',
    layer: 'normal',
    blinkEnabled: false,
    name: '  程序小助手  ',
  })

  assert.equal(launches, 1)

  assert.equal(updated.opacity, 70)

  assert.equal(updated.glowColor, '#FD84B5')

  assert.equal(updated.blinkEnabled, false)

  assert.equal(updated.layer, 'normal')

  assert.equal(updated.name, '程序小助手')

  assert.equal(
    'completionEffect' in
      JSON.parse(
        readFileSync(join(directory, 'desktop-pet-settings.json'), 'utf8'),
      ),
    false,
  )

  assert.throws(
    () => pet.configure({ name: '码'.repeat(13) }),
    new RegExp('设置无效'),
  )

  assert.throws(() => pet.configure({ name: '   ' }), new RegExp('设置无效'))

  assert.throws(() => pet.configure({ opacity: 34 }), new RegExp('设置无效'))

  assert.throws(
    () => pet.configure({ glowColor: '#abc' }),
    new RegExp('设置无效'),
  )

  rmSync(join(directory, 'desktop-pet-window.json'))

  await pet.configure({ enabled: false })
  const installed = await pet.changeSkin({ kind: 'png', bytes: original })

  assert.equal(installed.customSkin, true)

  await assert.rejects(
    pet.changeSkin({ kind: 'png', bytes: Buffer.from('fake') }),
    new RegExp('完整'),
  )

  assert.equal(pet.status().customSkin, true)

  assert.equal((await pet.changeSkin()).customSkin, false)
})

test('桌面窗口请求隐藏后保存显示开关，工作台可以重新显示', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-pet-hide-'))
  const settingsPath = join(directory, 'desktop-pet-settings.json')
  const windowPath = join(directory, 'desktop-pet-window.json')
  const pet = new DesktopPet(directory, async () => {
    const { revision } = JSON.parse(readFileSync(settingsPath, 'utf8'))

    writeFileSync(windowPath, JSON.stringify({ revision, at: Date.now() }))
  })

  context.after(() => {
    pet.close()

    rmSync(directory, { recursive: true, force: true })
  })

  await pet.configure({ opacity: 70 })

  const window = JSON.parse(readFileSync(windowPath, 'utf8'))
  const configure = context.mock.method(pet, 'configure')

  writeFileSync(
    windowPath,
    JSON.stringify({
      ...window,
      menuAction: { id: 'hide-request', action: 'hide' },
    }),
  )

  pet.start()

  const hide = configure.mock.calls[0]?.result

  assert.ok(hide instanceof Promise)

  rmSync(windowPath)

  const hidden = await hide

  assert.equal(hidden.enabled, false)

  assert.equal(hidden.visible, false)

  const reopened = new DesktopPet(directory)

  assert.equal(reopened.status().enabled, false)

  const shown = await pet.configure({ enabled: true })

  assert.equal(shown.enabled, true)

  assert.equal(shown.visible, true)

  assert.equal(shown.opacity, 70)

  pet.close()

  writeFileSync(
    windowPath,
    JSON.stringify({
      ...JSON.parse(readFileSync(windowPath, 'utf8')),
      menuAction: { id: 'hide-request', action: 'hide' },
    }),
  )

  pet.start()

  assert.equal(configure.mock.callCount(), 2)

  assert.equal(pet.status().enabled, true)

  const statePath = join(directory, 'desktop-pet-state.json')

  for (let attempt = 0; attempt < 100 && !existsSync(statePath); attempt++) {
    await delay(10)
  }

  assert.ok(existsSync(statePath))
})

test('桌宠菜单切换持久化层级，工作台跳转请求只执行一次', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-pet-menu-'))
  const settingsPath = join(directory, 'desktop-pet-settings.json')
  const windowPath = join(directory, 'desktop-pet-window.json')
  const open = context.mock.fn<(destination: string) => Promise<void>>(
    async () => {},
  )
  const changed = context.mock.fn()
  const pet = new DesktopPet(
    directory,
    async () => {},
    open,
    () => 2,
    changed,
  )
  const configure = context.mock.method(pet, 'configure')

  context.after(() => {
    pet.close()

    rmSync(directory, { recursive: true, force: true })
  })

  /** Emulate the window confirming the current settings and optionally carrying a menu click.
   * @param menuAction New menu click, if any.
   */
  function heartbeat(menuAction?: { id: string; action: string; at: number }) {
    const { revision } = JSON.parse(readFileSync(settingsPath, 'utf8'))

    writeFileSync(
      windowPath,
      JSON.stringify({ revision, at: Date.now(), menuAction }),
    )
  }

  writeFileSync(settingsPath, JSON.stringify({ enabled: true, layer: 'top' }))

  const toggle = { id: 'toggle', action: 'toggleTop', at: Date.now() }

  heartbeat(toggle)

  pet.start()

  for (
    let attempt = 0;
    attempt < 100 && pet.status().layer === 'top';
    attempt++
  ) {
    await delay(10)
  }

  heartbeat(toggle)

  assert.equal((await configure.mock.calls[0]?.result)?.layer, 'normal')

  assert.equal(changed.mock.calls[0]?.arguments[0]?.layer, 'normal')

  assert.equal(new DesktopPet(directory).status().layer, 'normal')

  const pending = { id: 'pending', action: 'pending', at: Date.now() }
  const statePath = join(directory, 'desktop-pet-state.json')

  heartbeat(pending)

  for (let attempt = 0; attempt < 160; attempt++) {
    if (
      existsSync(statePath) &&
      JSON.parse(readFileSync(statePath, 'utf8')).menuResult?.id === pending.id
    ) {
      break
    }

    await delay(10)
  }

  const state = JSON.parse(readFileSync(statePath, 'utf8'))

  assert.equal(state.pendingCount, 2)

  assert.deepEqual(state.menuResult, { id: pending.id, ok: true })

  const knowledge = {
    id: 'open-knowledge',
    action: 'knowledge',
    at: Date.now(),
  }

  heartbeat(knowledge)

  for (let attempt = 0; attempt < 160; attempt++) {
    if (
      JSON.parse(readFileSync(statePath, 'utf8')).menuResult?.id ===
      knowledge.id
    ) {
      break
    }

    await delay(10)
  }

  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')).menuResult, {
    id: knowledge.id,
    ok: true,
  })

  pet.close()

  pet.start()

  assert.deepEqual(
    open.mock.calls.map(({ arguments: args }) => args),
    [['pending'], ['knowledge']],
  )

  pet.close()
})

test('打开 CodeR 唤醒桌宠，伸完懒腰后重新空闲满 90 秒才休息', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-pet-wake-'))
  const statePath = join(directory, 'desktop-pet-state.json')
  const windowPath = join(directory, 'desktop-pet-window.json')
  const open = context.mock.fn(async () => {})
  const pet = new DesktopPet(directory, async () => {}, open)
  let now = 10000

  context.mock.method(Date, 'now', () => now)

  context.mock.timers.enable({ apis: ['setInterval'] })

  context.after(() => {
    pet.close()

    rmSync(directory, { recursive: true, force: true })
  })

  /** Wait for the agent's asynchronous write for this clock step.
   * @param expected Timestamp of the expected snapshot.
   */
  async function stateAt(expected: number) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (existsSync(statePath)) {
        const state = JSON.parse(readFileSync(statePath, 'utf8'))

        if (state.at === expected) {
          return state
        }
      }

      await delay(10)

      // 状态文件可见时，上次写入的回调可能还未结束。保持同一业务时间等待下一次采样。
      context.mock.timers.tick(500)
    }

    throw new Error('Desktop pet snapshot missing at ' + expected)
  }

  pet.start()

  assert.equal((await stateAt(now)).activity, 'idle')

  now += 90000

  context.mock.timers.tick(500)

  assert.equal((await stateAt(now)).activity, 'resting')
  const stretchUntil = now + 1350

  writeFileSync(
    windowPath,
    JSON.stringify({
      at: now,
      menuAction: { id: 'open', action: 'workspace', at: now, stretchUntil },
    }),
  )

  context.mock.timers.tick(500)

  await delay(0)

  now = stretchUntil

  context.mock.timers.tick(500)

  assert.equal((await stateAt(now)).activity, 'idle')

  assert.equal(open.mock.callCount(), 1)

  now = stretchUntil + 89999

  context.mock.timers.tick(500)

  assert.equal((await stateAt(now)).activity, 'idle')

  now++

  context.mock.timers.tick(500)

  assert.equal((await stateAt(now)).activity, 'resting')
})

test('迁移旧桌宠，保留多个上传形象并允许切换、删除及回到默认', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-pet-catalog-'))

  context.after(() => rmSync(directory, { recursive: true, force: true }))
  const pet = new DesktopPet(directory)
  const settingsFile = join(directory, 'desktop-pet-settings.json')

  await pet.configure({ enabled: false })

  const first = await pet.changeSkin({ kind: 'png', bytes: original })
  const oldSettings = JSON.parse(readFileSync(settingsFile, 'utf8'))

  delete oldSettings.skins

  writeFileSync(settingsFile, JSON.stringify(oldSettings))

  const reopened = new DesktopPet(directory)
  const legacy = { id: first.activeSkinId, name: '自定义形象' }

  assert.deepEqual(reopened.status().skins, [legacy])

  assert.equal(reopened.status().activeSkinId, legacy.id)

  const second = await reopened.changeSkin({
    kind: 'zip',
    bytes: await kit({ 'idle.png': original }),
    name: '装甲狸猫',
  })
  const custom = { id: second.activeSkinId, name: '装甲狸猫' }
  const skinsFolder = join(directory, 'desktop-pet-skins')
  const originalFrame = join(skinsFolder, legacy.id, 'idle-0.png')
  const customFrame = join(skinsFolder, custom.id, 'idle-0.png')

  assert.deepEqual(second.skins, [legacy, custom])

  assert.equal(existsSync(originalFrame), true)

  assert.equal(
    (await reopened.changeSkin({ select: legacy.id })).activeSkinId,
    legacy.id,
  )

  assert.deepEqual((await reopened.changeSkin()).skins, [legacy, custom])

  assert.equal(new DesktopPet(directory).status().activeSkinId, '')

  await assert.rejects(
    reopened.changeSkin({ remove: '' }),
    new RegExp('不存在'),
  )

  await assert.rejects(
    reopened.changeSkin({ select: '../xiaoma' }),
    new RegExp('不存在'),
  )

  await reopened.changeSkin({ select: custom.id })
  const inactiveDeleted = await reopened.changeSkin({ remove: legacy.id })

  assert.equal(inactiveDeleted.activeSkinId, custom.id)

  assert.equal(existsSync(originalFrame), false)

  assert.equal(existsSync(customFrame), true)

  const selectedDeleted = await reopened.changeSkin({ remove: custom.id })

  assert.equal(selectedDeleted.customSkin, false)

  assert.equal(selectedDeleted.activeSkinId, '')

  assert.deepEqual(selectedDeleted.skins, [])

  assert.equal(existsSync(customFrame), false)

  assert.deepEqual(new DesktopPet(directory).status().skins, [])
})

test('内置小码样例可导入，保存到桌面会复用同内容文件并保留同名旧文件', async (context) => {
  const desktop = mkdtempSync(join(tmpdir(), 'coder-pet-sample-'))

  context.after(() => rmSync(desktop, { recursive: true, force: true }))
  const existing = join(desktop, '小码.zip')

  writeFileSync(existing, '原有文件')

  const { name } = await saveDesktopPetSample(desktop)
  const bytes = readFileSync(join(desktop, name))
  const { tracks } = await readPetSkin('zip', bytes)

  assert.equal(name, '小码 (2).zip')

  assert.equal(readFileSync(existing, 'utf8'), '原有文件')

  assert.deepEqual([...tracks.keys()].sort(), [...desktopPetPoses].sort())
  const working = tracks.get('working')!

  assert.ok(working.some((frame) => !frame.equals(working[0])))

  assert.deepEqual(await saveDesktopPetSample(desktop), { name })
})
