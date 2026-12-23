import type {
  DesktopPetPose,
  DesktopPetScale,
  DesktopPetSettings,
} from '@coder/protocol/desktopPet'

export function createPetRenderer(
  canvas: HTMLCanvasElement,
  onPose: (pose: DesktopPetPose) => void,
): {
  configure(settings: DesktopPetSettings): void
  setScale(scale: DesktopPetScale): void
  setEnergy(color: string, charging: boolean): void
  dispose(): void
}
