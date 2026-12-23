import type { DesktopPetPose } from '@coder/protocol/desktopPet'
import type { RemoteMemory } from '@coder/protocol/computerMemory'
import type { DesktopPetActivity } from './DesktopPetActivity'

/** Compose temporary reactions, device pressure and idle posture independently of rendering. */
export class DesktopPetScene {
  private tired = false
  private memoryAt = 0
  private idleSince = 0

  /** Restart the idle countdown when the pet is woken.
   * @param idleSince Earliest time the pet can begin idling after the interaction.
   */
  wake(idleSince: number) {
    this.idleSince = idleSince
  }

  /** Apply memory hysteresis and forget unavailable measurements.
   * @param memory Shared CodeR memory snapshot, or null when monitoring is off.
   * @param now Time at which the resource monitor returned the snapshot.
   */
  observeMemory(
    memory: Pick<RemoteMemory, 'totalBytes' | 'availableBytes'> | null,
    now = Date.now(),
  ) {
    if (
      !memory ||
      memory.totalBytes <= 0 ||
      !Number.isFinite(memory.totalBytes) ||
      !Number.isFinite(memory.availableBytes)
    ) {
      this.tired = false

      this.memoryAt = 0

      return
    }
    const used = (memory.totalBytes - memory.availableBytes) / memory.totalBytes

    this.memoryAt = now

    this.tired = this.tired ? used >= 0.85 : used >= 0.9
  }

  /** Resolve one scene for both native windows.
   * @param task Shared projection of agent activity.
   * @param now Snapshot timestamp in milliseconds.
   */
  resolve(task: DesktopPetActivity, now = Date.now()) {
    const { activity, cue, runningCount } = task.state(now)
    const memoryHigh = this.tired && now - this.memoryAt <= 45000

    if (activity === 'idle') {
      this.idleSince ||= now
    } else {
      this.idleSince = 0
    }
    let pose: DesktopPetPose

    if (activity === 'success' || activity === 'error') {
      pose = activity === 'success' ? 'happy' : 'sad'
    } else if (memoryHigh) {
      pose = 'tired'
    } else {
      pose =
        activity === 'idle' && now - this.idleSince >= 90000
          ? 'resting'
          : activity
    }

    return {
      activity: pose,
      cue,
      runningCount,
      notice: memoryHigh ? 'memoryHigh' : '',
    }
  }
}
