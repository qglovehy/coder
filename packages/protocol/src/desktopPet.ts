import type { RemoteBattery } from './remote'

export const desktopPetScales = ['75', '100', '125', '150'] as const
export type DesktopPetScale = (typeof desktopPetScales)[number]
export const desktopPetLayers = ['top', 'normal'] as const
export type DesktopPetLayer = (typeof desktopPetLayers)[number]
export const minDesktopPetOpacity = 35
export const desktopPetOpacityStep = 5
export const maxDesktopPetUpload = 12 * 1024 * 1024
export const desktopPetUploadChunk = 48 * 1024
export const maxDesktopPetNameLength = 12
export const desktopPetPoses = [
  'idle',
  'working',
  'waiting',
  'happy',
  'sad',
  'tired',
  'resting',
  'swimming',
  'angry',
  'offline',
] as const
export type DesktopPetPose = (typeof desktopPetPoses)[number]

export interface DesktopPetSettings {
  name: string
  enabled: boolean
  scale: DesktopPetScale
  color: string
  opacity: number
  layer: DesktopPetLayer
  glowColor: string
  glowEnabled: boolean
  blinkEnabled: boolean
  motionEnabled: boolean
}

export interface DesktopPetStatus extends DesktopPetSettings {
  available: boolean
  visible: boolean
  customSkin: boolean
  sampleAvailable: boolean
  activeSkinId: string
  skins: DesktopPetSkin[]
}

export interface DesktopPetSkin {
  id: string
  name: string
}

export interface DesktopPetPendingConversation {
  id: string
  projectId: string
  name: string
}

export const defaultDesktopPet: DesktopPetSettings = {
  name: '小码',
  enabled: true,
  scale: '100',
  color: '#7CF5CA',
  opacity: 100,
  layer: 'top',
  glowColor: '#83C4FF',
  glowEnabled: true,
  blinkEnabled: true,
  motionEnabled: true,
}

export const desktopPetColorPattern = new RegExp('^#[0-9A-F]{6}$', 'i')
export const desktopPetColorPresets = [
  { value: '#7CF5CA', label: '薄荷绿' },
  { value: '#83C4FF', label: '天蓝' },
  { value: '#C6A7FF', label: '淡紫' },
  { value: '#FFB76E', label: '暖橙' },
] as const

export const desktopPetUnknownEnergyColor = '#70839C'
const energyStops = [
  [0, 255, 86, 96],
  [20, 255, 140, 86],
  [45, 255, 214, 107],
  [70, 159, 239, 146],
  [100, 109, 242, 225],
] as const

/** Select the chest core color from the computer's latest battery reading.
 * @param battery Latest reading from the connected computer.
 */
export function desktopPetEnergyColor(
  battery: Pick<RemoteBattery, 'status' | 'percent'> | null,
) {
  const percent = battery?.percent

  if (
    battery?.status !== 'available' ||
    percent == null ||
    !Number.isFinite(percent) ||
    percent < 0 ||
    percent > 100
  ) {
    return desktopPetUnknownEnergyColor
  }

  const upperIndex = energyStops.findIndex(([limit]) => percent <= limit)
  const [floor, ...low] = energyStops[Math.max(0, upperIndex - 1)]
  const [ceiling, ...high] = energyStops[upperIndex]
  const fraction = ceiling === floor ? 0 : (percent - floor) / (ceiling - floor)

  return (
    '#' +
    low
      .map((channel, index) =>
        Math.round(channel + (high[index] - channel) * fraction)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
      .toUpperCase()
  )
}

/** Show the chest lightning only for an available battery that is charging.
 * @param battery Latest reading from the connected computer.
 */
export function desktopPetCharging(
  battery: Pick<RemoteBattery, 'status' | 'charging'> | null,
) {
  return battery?.status === 'available' && battery.charging === true
}

/** Check the name shown by the workbench and native desktop window.
 * @param name User-visible desktop pet name.
 */
export function validDesktopPetName(name: unknown): name is string {
  if (typeof name !== 'string') {
    return false
  }
  const value = name.trim()

  return (
    Boolean(value) &&
    [...value].length <= maxDesktopPetNameLength &&
    !new RegExp('\\p{Cc}', 'u').test(value)
  )
}

/** Check the percentage shared by the desktop window and its settings control.
 * @param value User-selected window opacity percentage.
 */
export function validDesktopPetOpacity(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    value >= minDesktopPetOpacity &&
    value <= 100 &&
    value % desktopPetOpacityStep === 0
  )
}
