import { randomUUID } from 'node:crypto'
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { rename, rm, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import type { RemoteMemory } from '@coder/protocol/computerMemory'
import type { RemoteBattery } from '@coder/protocol/remote'
import {
  defaultDesktopPet,
  desktopPetCharging,
  desktopPetColorPattern,
  desktopPetEnergyColor,
  desktopPetUnknownEnergyColor,
  desktopPetLayers,
  desktopPetPoses,
  desktopPetScales,
  validDesktopPetOpacity,
  validDesktopPetName,
  type DesktopPetSettings,
  type DesktopPetSkin,
  type DesktopPetStatus,
} from '@coder/protocol/desktopPet'
import { DesktopPetActivity } from './DesktopPetActivity'
import { DesktopPetScene } from './DesktopPetScene'
import { launchDesktopPet, retirePreviousDesktopPets } from './launcher'
import { DesktopPetUpload } from './DesktopPetUpload'
import { hasDesktopPetSample } from './sample'
import { readPetSkin } from './skinArchive.mjs'

type StoredSettings = DesktopPetSettings & {
  skin: string
  skins: DesktopPetSkin[]
}
type SkinChange =
  | { kind: 'png' | 'zip'; bytes: Buffer; name?: string }
  | { select: unknown }
  | { remove: unknown }
type WindowMenuRequest = {
  id: string
  action: string
  at?: number
  stretchUntil?: number
}
export type DesktopPetWorkbenchDestination =
  'workspace' | 'pending' | 'settings' | 'knowledge'
const skinId = new RegExp('^[0-9a-f]{32}$')
const toggles = [
  'enabled',
  'glowEnabled',
  'blinkEnabled',
  'motionEnabled',
] as const
const colors = ['color', 'glowColor'] as const
const preferenceKeys = new Set([
  ...toggles,
  ...colors,
  'scale',
  'opacity',
  'layer',
  'name',
])

/** 读取本地 JSON 快照，缺失或临时不可读时交由调用者处理。
 * @param path 当前用户配置目录内的快照路径。
 */
function read<T>(path: string): Partial<T> {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'))

    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

export class DesktopPet {
  readonly activity = new DesktopPetActivity()
  readonly uploads = new DesktopPetUpload()
  private readonly sampleAvailable = hasDesktopPetSample()
  private scene = new DesktopPetScene()
  private readMemory?: () => Promise<RemoteMemory> | null
  private memoryPending = false
  private publishing = false
  private energyColor = desktopPetUnknownEnergyColor
  private charging = false
  private nextMemoryAt = 0
  private published?: ReturnType<DesktopPetScene['resolve']> & {
    at: number
    energyColor: string
    charging: boolean
    pendingCount: number
    menuResult?: { id: string; ok: boolean }
  }
  private settingsPath: string
  private windowPath: string
  private statePath: string
  private skinDirectory: string
  private timer?: ReturnType<typeof setInterval>
  private pending?: Promise<DesktopPetStatus>
  private lastMenuRequestId?: string
  private openingWorkbench = false
  private menuResult?: { id: string; ok: boolean }
  private launching?: Promise<void>
  private lastRecovery = 0
  private stateWarning = false
  private startGeneration = 0
  private previousRetired = false

  /** 连接代理与同一用户的桌面窗口。
   * @param directory 当前代理的私有配置目录。
   * @param launch 启动固定的桌宠窗口，测试时可注入。
   * @param openWorkbench 打开本机工作台的固定入口。
   * @param pendingCount 待处理的统一会话数。
   * @param menuSettingsChanged Publish confirmed native preference changes to the workbench.
   * @param retirePrevious 关闭历史迁移目录残留窗口的可替换操作。
   */
  constructor(
    directory: string,
    private readonly launch = () => launchDesktopPet(directory),
    private readonly openWorkbench?: (
      destination: DesktopPetWorkbenchDestination,
    ) => Promise<void>,
    private readonly pendingCount = () => 0,
    private readonly menuSettingsChanged?: (settings: DesktopPetStatus) => void,
    private readonly retirePrevious = () =>
      retirePreviousDesktopPets(directory),
  ) {
    this.settingsPath = join(directory, 'desktop-pet-settings.json')

    this.windowPath = join(directory, 'desktop-pet-window.json')

    this.statePath = join(directory, 'desktop-pet-state.json')

    this.skinDirectory = join(directory, 'desktop-pet-skins')

    mkdirSync(directory, { recursive: true })
  }

  /** 在同目录内替换文件，避免窗口读到部分写入的数据。
   * @param path 文件路径。
   * @param value 配置或状态快照。
   */
  private async write(path: string, value: unknown) {
    const temporary = path + '.' + randomUUID()

    try {
      await writeFile(temporary, JSON.stringify(value), { mode: 0o600 })

      for (let attempt = 0; ; attempt++) {
        try {
          await rename(temporary, path)
          break
        } catch (cause) {
          if (
            attempt >= 4 ||
            !['EBUSY', 'EPERM', 'EACCES'].includes(
              (cause as NodeJS.ErrnoException).code ?? '',
            )
          ) {
            throw cause
          }

          await delay(25 * (attempt + 1))
        }
      }
    } finally {
      await rm(temporary, { force: true })
    }
  }

  /** 返回用户偏好与独立窗口的心跳。 */
  status(): DesktopPetStatus {
    const { skin, skins, ...settings } = this.settings()

    return {
      available: true,
      visible: Boolean(this.windowStatus()),
      customSkin: Boolean(skin),
      sampleAvailable: this.sampleAvailable,
      activeSkinId: skin,
      skins,
      ...settings,
    }
  }

  /** Read validated user preferences with defaults for settings from earlier versions. */
  private settings(): StoredSettings {
    const saved = read<StoredSettings>(this.settingsPath)
    const skin =
      typeof saved.skin === 'string' && skinId.test(saved.skin)
        ? saved.skin
        : ''
    const skins = Array.isArray(saved.skins)
      ? saved.skins.filter(
          (entry) =>
            typeof entry?.id === 'string' &&
            skinId.test(entry.id) &&
            typeof entry.name === 'string' &&
            entry.name.length > 0,
        )
      : []

    if (skin && !skins.some(({ id }) => id === skin)) {
      skins.push({ id: skin, name: '自定义形象' })
    }

    return {
      name: validDesktopPetName(saved.name)
        ? saved.name.trim()
        : defaultDesktopPet.name,
      enabled: saved.enabled !== false,
      scale:
        desktopPetScales.find((scale) => scale === saved.scale) ??
        defaultDesktopPet.scale,
      color:
        typeof saved.color === 'string' &&
        desktopPetColorPattern.test(saved.color)
          ? saved.color
          : defaultDesktopPet.color,
      opacity: validDesktopPetOpacity(saved.opacity)
        ? saved.opacity
        : defaultDesktopPet.opacity,
      layer: saved.layer === 'normal' ? 'normal' : 'top',
      glowColor:
        typeof saved.glowColor === 'string' &&
        desktopPetColorPattern.test(saved.glowColor)
          ? saved.glowColor
          : defaultDesktopPet.glowColor,
      glowEnabled: saved.glowEnabled !== false,
      blinkEnabled: saved.blinkEnabled !== false,
      motionEnabled: saved.motionEnabled !== false,
      skin,
      skins,
    }
  }

  /** 读取已显示窗口确认的设置，过期心跳视为窗口已关闭。 */
  private windowStatus() {
    const window = read<{
      at: number
      revision: string
      menuAction: WindowMenuRequest | null
    }>(this.windowPath)

    return typeof window.at === 'number' &&
      Math.abs(Date.now() - window.at) < 6500
      ? window
      : undefined
  }

  /** 串行应用开关、大小或颜色，等待原生窗口确认。
   * @param change 来自已认证客户端的部分设置。
   */
  configure(change: unknown) {
    if (this.pending) {
      throw new Error('桌面宠物正在应用设置，请稍后重试')
    }

    if (!change || typeof change !== 'object' || Array.isArray(change)) {
      throw new Error('桌面宠物设置无效')
    }
    const patch = change as Partial<DesktopPetSettings>

    if (
      Object.keys(patch).some((key) => !preferenceKeys.has(key)) ||
      toggles.some((key) => key in patch && typeof patch[key] !== 'boolean') ||
      ('scale' in patch && !desktopPetScales.includes(patch.scale!)) ||
      ('layer' in patch && !desktopPetLayers.includes(patch.layer!)) ||
      colors.some(
        (key) =>
          key in patch &&
          (typeof patch[key] !== 'string' ||
            !desktopPetColorPattern.test(patch[key])),
      ) ||
      ('opacity' in patch && !validDesktopPetOpacity(patch.opacity)) ||
      ('name' in patch && !validDesktopPetName(patch.name))
    ) {
      throw new Error('桌面宠物设置无效')
    }

    const previous = this.settings()
    const next = {
      ...previous,
      ...patch,
      name: patch.name?.trim() ?? previous.name,
      color: patch.color?.toUpperCase() ?? previous.color,
      glowColor: patch.glowColor?.toUpperCase() ?? previous.glowColor,
    }

    this.pending = this.apply(next, previous).finally(() => {
      this.pending = undefined
    })

    return this.pending
  }

  /** Serialize imports, selection and deletion with native preference updates.
   * @param change Uploaded file or catalog action. Defaults to selecting the built-in pet.
   */
  changeSkin(change: SkinChange = { select: '' }) {
    if (this.pending) {
      throw new Error('桌面宠物正在应用设置，请稍后重试')
    }

    this.pending = this.updateSkin(change).finally(() => {
      this.pending = undefined
    })

    return this.pending
  }

  /** Apply a catalog change and clean up deleted frames after the window confirms.
   * @param change Uploaded file or requested selection or deletion.
   */
  private async updateSkin(change: SkinChange) {
    const previous = this.settings()

    if ('kind' in change) {
      return this.installSkin(change, previous)
    }
    const removing = 'remove' in change
    const id = removing ? change.remove : change.select

    if (
      typeof id !== 'string' ||
      ((id !== '' || removing) &&
        !previous.skins.some((entry) => entry.id === id))
    ) {
      throw new Error('桌宠形象不存在')
    }

    if (!removing) {
      return id === previous.skin
        ? this.status()
        : this.apply({ ...previous, skin: id }, previous)
    }
    const result = await this.apply(
      {
        ...previous,
        skin: previous.skin === id ? '' : previous.skin,
        skins: previous.skins.filter((entry) => entry.id !== id),
      },
      previous,
    )

    this.removeSkin(id)

    return result
  }

  /** Stage native-readable image tracks before changing the selected skin.
   * @param source Uploaded PNG or ZIP file.
   * @param previous Preferences and catalog before the upload.
   */
  private async installSkin(
    source: Extract<SkinChange, { kind: string }>,
    previous: StoredSettings,
  ) {
    const skin = randomUUID().replaceAll('-', '')

    try {
      const { fps, tracks } = await readPetSkin(source.kind, source.bytes)
      const staged = join(this.skinDirectory, skin)

      mkdirSync(staged, { recursive: true, mode: 0o700 })
      const frames: Record<string, string[]> = {}

      for (const [state, images] of tracks) {
        frames[state] = images.map((image, index) => {
          const file = state + '-' + index + '.png'

          writeFileSync(join(staged, file), image, {
            mode: 0o600,
            flag: 'wx',
          })

          return file
        })
      }

      await this.write(join(staged, 'skin.json'), { fps, frames })

      return await this.apply(
        {
          ...previous,
          skin,
          skins: [
            ...previous.skins,
            { id: skin, name: source.name || '自定义形象' },
          ],
        },
        previous,
      )
    } catch (cause) {
      this.removeSkin(skin)
      throw cause
    }
  }

  /** Remove only the generated files from one previously validated skin version.
   * @param id Identifier for a private skin version directory.
   */
  private removeSkin(id: string) {
    if (!skinId.test(id)) {
      return
    }
    const folder = join(this.skinDirectory, id)

    try {
      for (const file of readdirSync(folder)) {
        if (
          file === 'skin.json' ||
          new RegExp('^punch-\\d+\\.png$').test(file) ||
          desktopPetPoses.some((pose) =>
            new RegExp('^' + pose + '-\\d+\\.png$').test(file),
          )
        ) {
          rmSync(join(folder, file), { force: true })
        }
      }

      rmdirSync(folder)
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('桌面宠物旧形象清理失败', cause)
      }
    }
  }

  /** 保存设置并确认显示状态，在桌面不可用时恢复上次设置。
   * @param next 这次提交的完整设置。
   * @param previous 回退时使用的上次设置。
   */
  private async apply(next: StoredSettings, previous: StoredSettings) {
    const revision = randomUUID()

    await this.write(this.settingsPath, { ...next, revision })

    try {
      if (next.enabled && !this.windowStatus()) {
        await this.launchWindow()
      }
      const expires = Date.now() + 7000
      do {
        const window = this.windowStatus()

        if (next.enabled ? window?.revision === revision : !window) {
          return this.status()
        }

        await delay(120)
      } while (Date.now() < expires)
      throw new Error('桌面宠物未确认设置')
    } catch (cause) {
      await this.write(this.settingsPath, {
        ...previous,
        revision: randomUUID(),
      })

      console.warn('桌面宠物应用设置失败', cause)
      throw new Error('无法应用桌面宠物设置，请确认已登录电脑桌面后重试')
    }
  }

  /** Coalesce manual application with recovery of an enabled window. */
  private launchWindow() {
    this.launching ??= (async () => {
      if (!this.previousRetired) {
        await this.retirePrevious()

        this.previousRetired = true
      }

      await this.launch()
    })().finally(() => {
      this.launching = undefined
    })

    return this.launching
  }

  /** Handle a new action from the native menu once, after other settings have settled.
   * @param request Menu action carried by the visible window's heartbeat.
   */
  private handleWindowMenu(request?: WindowMenuRequest | null) {
    if (
      this.pending ||
      typeof request?.id !== 'string' ||
      !request.id ||
      request.id === this.lastMenuRequestId ||
      (request.at !== undefined &&
        (!Number.isFinite(request.at) ||
          Math.abs(Date.now() - request.at) >= 6500))
    ) {
      return false
    }

    let operation: Promise<unknown>

    switch (request.action) {
      case 'hide': {
        operation = this.configure({ enabled: false }).then(
          this.menuSettingsChanged,
        )
        break
      }
      case 'toggleTop': {
        operation = this.configure({
          layer: this.settings().layer === 'normal' ? 'top' : 'normal',
        }).then(this.menuSettingsChanged)
        break
      }
      case 'workspace':
      case 'pending':
      case 'knowledge':
      case 'settings': {
        if (!this.openWorkbench || this.openingWorkbench) {
          return false
        }

        operation = this.openWorkbench(request.action).finally(() => {
          this.openingWorkbench = false
        })

        this.openingWorkbench = true

        if (request.action === 'workspace') {
          const now = Date.now()
          const until = request.stretchUntil

          this.scene.wake(
            typeof until === 'number' && until > now && until - now <= 3000
              ? until
              : now,
          )
        }
        break
      }
      default: {
        return false
      }
    }

    this.lastMenuRequestId = request.id

    void operation.then(
      () => {
        this.menuResult = { id: request.id, ok: true }
      },
      (cause) => {
        this.menuResult = { id: request.id, ok: false }

        console.warn('桌宠菜单操作失败：' + request.action, cause)
      },
    )

    return true
  }

  /** 仅在启用时发布匿名任务状态，恢复已开启但尚未显示的窗口。 */
  private tick() {
    if (!this.settings().enabled) {
      return
    }
    const window = this.windowStatus()

    if (this.handleWindowMenu(window?.menuAction)) {
      return
    }
    const now = Date.now()

    if (window) {
      this.sampleMemory(now)
    }

    if (!this.publishing) {
      this.publishing = true

      void this.publish(now).finally(() => {
        this.publishing = false
      })
    }

    if (
      !window &&
      !this.pending &&
      !this.launching &&
      Date.now() - this.lastRecovery >= 30000
    ) {
      this.lastRecovery = Date.now()

      void this.launchWindow().catch(() => {})
    }
  }

  /** Share the workbench's low-frequency memory sample only while the pet is visible.
   * @param now Current snapshot time.
   */
  private sampleMemory(now: number) {
    if (!this.readMemory || this.memoryPending || now < this.nextMemoryAt) {
      return
    }

    this.memoryPending = true

    this.nextMemoryAt = now + 5000

    void Promise.resolve()
      .then(() => this.readMemory?.() ?? null)
      .then((sample) => {
        this.scene.observeMemory(sample)
      })
      .catch(() => {})
      .finally(() => {
        this.memoryPending = false
      })
  }

  /** Use the shared device battery sample without starting a second poller.
   * @param battery Latest battery sample from the device monitor.
   */
  observeBattery(battery: RemoteBattery) {
    const color = desktopPetEnergyColor(battery)
    const charging = desktopPetCharging(battery)

    if (color !== this.energyColor || charging !== this.charging) {
      this.energyColor = color

      this.charging = charging

      if (this.timer) {
        this.tick()
      }
    }
  }

  /** Publish only state changes and a lightweight heartbeat for offline detection.
   * @param now Current snapshot time.
   */
  private async publish(now: number) {
    const next = {
      ...this.scene.resolve(this.activity, now),
      energyColor: this.energyColor,
      charging: this.charging,
      pendingCount: this.pendingCount(),
      menuResult: this.menuResult,
    }

    const prev = this.published

    if (
      prev?.activity === next.activity &&
      prev.cue === next.cue &&
      prev.runningCount === next.runningCount &&
      prev.notice === next.notice &&
      prev.energyColor === next.energyColor &&
      prev.charging === next.charging &&
      prev.pendingCount === next.pendingCount &&
      prev.menuResult === next.menuResult &&
      now - prev.at < 2000
    ) {
      return
    }

    try {
      const snapshot = { ...next, at: now }

      await this.write(this.statePath, snapshot)

      this.published = snapshot

      this.stateWarning = false
    } catch (cause) {
      if (!this.stateWarning) {
        console.warn('桌面宠物写入状态失败', cause)

        this.stateWarning = true
      }
    }
  }

  /** Start the device-state projection after the main agent is ready.
   * @param readMemory Optional reader for the existing shared resource monitor.
   */
  start(readMemory?: () => Promise<RemoteMemory> | null) {
    const generation = ++this.startGeneration

    clearInterval(this.timer)

    this.readMemory = readMemory

    try {
      writeFileSync(this.settingsPath, JSON.stringify(defaultDesktopPet), {
        flag: 'wx',
        mode: 0o600,
      })
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') {
        console.warn('桌面宠物默认设置写入失败', cause)

        return
      }
    }

    const begin = () => {
      if (generation !== this.startGeneration) {
        return
      }

      this.tick()

      this.timer = setInterval(() => this.tick(), 500)

      this.timer.unref()
    }
    const retirement = this.retirePrevious()

    if (retirement) {
      void retirement
        .then(() => {
          this.previousRetired = true
        })
        .catch((cause) => {
          console.warn('清理旧目录桌宠失败', cause)
        })
        .then(begin)
    } else {
      this.previousRetired = true

      begin()
    }
  }

  /** 停止发布，窗口会在心跳过期后显示离线。 */
  close() {
    this.startGeneration++

    clearInterval(this.timer)
  }
}
