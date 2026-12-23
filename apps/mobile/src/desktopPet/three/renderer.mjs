import * as THREE from 'three'
import { desktopPetPoses } from '@coder/protocol/desktopPet'
import poses from '../../../../../scripts/desktop-pet/motions.json'
import faces from '../../../../../scripts/desktop-pet/faces.json'
import fireAsset from '../../../../../scripts/desktop-pet/fire.json'
import { createXiaoma } from './xiaoma.mjs'

const poseInterval = 3000

/** Place Xiaoma in an isolated WebGL renderer that can be embedded in a desktop host.
 * @param canvas HTML canvas owned by the host.
 * @param onPose Receive the current preview pose when the cycle advances.
 */
export function createPetRenderer(canvas, onPose) {
  const gpu = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: 'low-power',
  })

  gpu.setClearColor(0, 0)

  gpu.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))

  gpu.toneMapping = THREE.ACESFilmicToneMapping
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 30)

  camera.position.set(0, 0.52, 6.9)

  camera.lookAt(0, 0.25, 0)

  scene.add(new THREE.HemisphereLight('#e4f3ff', '#1d2e5d', 2.35))
  const key = new THREE.DirectionalLight('#fff2df', 3.2)

  key.position.set(-3, 5, 4)

  scene.add(key)
  const rim = new THREE.DirectionalLight('#71d5ff', 2.8)

  rim.position.set(3, 1, -3)

  scene.add(rim)
  const rig = createXiaoma()
  const turntable = new THREE.Group()

  turntable.add(rig.root)

  scene.add(turntable)
  const preferences = {
    color: '#7CF5CA',
    glowColor: '#83C4FF',
    motionEnabled: true,
    blinkEnabled: true,
    glowEnabled: true,
  }
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  const glowTint = new THREE.Color(preferences.glowColor)
  const lightCore = new THREE.Color()
  const white = new THREE.Color('white')
  let poseIndex = -1
  let cycleStart
  let scale = 1
  let rotation = -0.12
  let pointer = null
  let handle = 0
  let disposed = false
  let lightLevel = 0
  let lastFrame = performance.now()

  /** Resize the backing buffer using CSS pixels and the bounded device scale. */
  function resize() {
    const width = Math.max(canvas.clientWidth, 1)
    const height = Math.max(canvas.clientHeight, 1)

    gpu.setSize(width, height, false)

    camera.aspect = width / height

    camera.zoom = scale * Math.min(0.86, camera.aspect * 0.94)

    camera.updateProjectionMatrix()
  }

  /** Interpolate pose values without allocating a timeline on each frame.
   * @param values Shared profile keyframes.
   * @param progress Current fraction of the pose.
   */
  function sample(values, progress) {
    const index = progress * (values.length - 1)
    const low = Math.min(Math.floor(index), values.length - 2)
    const fraction = (1 - Math.cos((index - low) * Math.PI)) / 2

    return THREE.MathUtils.lerp(values[low], values[low + 1], fraction)
  }

  /** Render one active or user-rotated preview frame.
   * @param now Current high-resolution render timestamp.
   */
  function draw(now) {
    if (disposed) {
      return
    }

    handle = requestAnimationFrame(draw)

    cycleStart ??= now
    const time = now - cycleStart
    const next = Math.floor(time / poseInterval) % desktopPetPoses.length
    const activity = desktopPetPoses[next]

    if (next !== poseIndex) {
      poseIndex = next

      onPose(activity)
    }
    const elapsed = (time % poseInterval) / 1000
    const profile = poses[activity]
    const moving =
      !reduced.matches && preferences.motionEnabled && pointer === null
    const progress = profile.once
      ? Math.min(1, elapsed / profile.seconds)
      : (elapsed / profile.seconds) % 1

    rig.root.position.y = moving ? sample(profile.lift, progress) / 45 : 0

    rig.root.position.x =
      moving && profile.sway ? sample(profile.sway, progress) / 48 : 0

    const tilt = Array.isArray(profile.tilt)
      ? sample(profile.tilt, progress)
      : profile.tilt

    rig.root.rotation.z =
      moving || profile.bedding ? THREE.MathUtils.degToRad(-(tilt || 0)) : 0

    rig.accessories.pillow.visible = rig.accessories.blanket.visible = Boolean(
      profile.bedding,
    )

    turntable.rotation.y = rotation

    for (let i = 0; i < rig.arms.length; i++) {
      const side = i ? 1 : -1
      const track = moving && profile.arms?.[i ? 'right' : 'left']
      const arm = rig.arms[i]

      arm.rotation.x =
        moving && activity === 'swimming'
          ? Math.sin(progress * Math.PI * 2 + i * Math.PI) * 0.5
          : 0

      arm.rotation.z =
        side * 0.28 -
        (track ? THREE.MathUtils.degToRad(sample(track.angle, progress)) : 0)
    }
    const targetLight = preferences.glowEnabled
      ? 0.66 + (profile.glow || 0) * 0.34
      : 0

    lightLevel = reduced.matches
      ? targetLight
      : THREE.MathUtils.damp(
          lightLevel,
          targetLight,
          9,
          Math.max(0, now - lastFrame) / 1000,
        )

    lastFrame = now

    rig.lamp.emissiveIntensity = 0.45

    lightCore.copy(glowTint).lerp(white, lightLevel * 0.6)

    rig.accent.emissive.copy(lightCore)

    rig.accent.emissiveIntensity = lightLevel * 2.2

    for (const { material, opacity } of rig.glowLayers) {
      material.opacity = opacity * lightLevel
    }

    rig.fire.visible = Boolean(
      moving && profile.fire && elapsed < profile.seconds,
    )

    if (rig.fire.visible) {
      rig.fire.scale.setScalar(sample(fireAsset.scale, progress))
      const opacity = sample(fireAsset.opacity, progress)

      for (const part of rig.fire.children) {
        part.material.opacity = opacity
      }
    }
    const blink =
      moving &&
      preferences.blinkEnabled &&
      faces[activity].blink &&
      elapsed % 4.4 > 4.24

    rig.expression(activity, preferences.color, blink)

    gpu.render(scene, camera)
  }

  /** Begin a rotation gesture.
   * @param event Pointer input on the preview.
   */
  function beginDrag(event) {
    pointer = event.clientX

    canvas.setPointerCapture(event.pointerId)
  }

  /** Rotate the model about its vertical axis.
   * @param event Pointer input on the preview.
   */
  function moveDrag(event) {
    if (pointer !== null) {
      rotation += (event.clientX - pointer) * 0.018

      pointer = event.clientX
    }
  }

  /** Release the preview gesture and resume its motion clock. */
  function endDrag() {
    pointer = null
  }

  const observer = new ResizeObserver(resize)

  observer.observe(canvas)

  canvas.addEventListener('pointerdown', beginDrag)

  canvas.addEventListener('pointermove', moveDrag)

  canvas.addEventListener('lostpointercapture', endDrag)

  resize()

  handle = requestAnimationFrame(draw)

  return {
    /** Update the renderer using the existing desktop-pet settings.
     * @param settings Current appearance and playback preferences.
     */
    configure(settings) {
      Object.assign(preferences, settings)

      rig.accent.color.set(preferences.glowColor)

      glowTint.set(preferences.glowColor)

      for (const { material } of rig.glowLayers) {
        material.color.copy(glowTint)
      }
    },
    /** Update the battery color and charging indicator without restarting the pose.
     * @param color Shared battery presentation color.
     * @param charging Whether the battery is actively charging.
     */
    setEnergy(color, charging) {
      rig.accessories.energy.color.set(color)

      rig.accessories.chargingBolt.visible = charging
    },
    /** Match the selected size without changing the dimensions of the preview panel.
     * @param size Desktop pet scale percentage.
     */
    setScale(size) {
      scale = Number(size) / 100

      resize()
    },
    /** Release the preview loop, browser listeners and all WebGL resources. */
    dispose() {
      disposed = true

      cancelAnimationFrame(handle)

      observer.disconnect()

      canvas.removeEventListener('pointerdown', beginDrag)

      canvas.removeEventListener('pointermove', moveDrag)

      canvas.removeEventListener('lostpointercapture', endDrag)
      const geometries = new Set()
      const materials = new Set()

      rig.root.traverse((object) => {
        if (object.isMesh) {
          geometries.add(object.geometry)

          materials.add(object.material)
        }
      })

      geometries.forEach((geometry) => geometry.dispose())

      materials.forEach((material) => material.dispose())

      rig.texture.dispose()

      gpu.dispose()
    },
  }
}
