import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import faces from '../../../../../scripts/desktop-pet/faces.json'
import fireAsset from '../../../../../scripts/desktop-pet/fire.json'
import { createPetAccessories } from './accessories.mjs'

/** Model the original Xiaoma silhouette and its articulated accessories.
 * @param pose Initial face from the shared desktop-pet catalogue.
 */
export function createXiaoma(pose = 'idle') {
  const root = new THREE.Group()
  const shell = new THREE.MeshPhysicalMaterial({
    color: '#213a78',
    metalness: 0.32,
    roughness: 0.29,
    clearcoat: 0.9,
  })
  const trim = new THREE.MeshStandardMaterial({
    color: '#8982bc',
    metalness: 0.46,
    roughness: 0.27,
  })
  const glass = new THREE.MeshPhysicalMaterial({
    color: '#0c111f',
    roughness: 0.25,
    metalness: 0.1,
    clearcoat: 1,
  })
  const lamp = new THREE.MeshStandardMaterial({
    color: '#ffa22a',
    emissive: '#cc6708',
    emissiveIntensity: 0.52,
    metalness: 0.24,
    roughness: 0.21,
  })
  const accent = new THREE.MeshStandardMaterial({
    color: '#7cf5ca',
    emissive: '#7cf5ca',
    emissiveIntensity: 0.38,
    roughness: 0.32,
  })
  const ball = new THREE.SphereGeometry(1, 20, 14)
  const glowLayers = [
    { width: 0.028, opacity: 0.1 },
    { width: 0.014, opacity: 0.22 },
  ].map(({ width, opacity }) => ({
    width,
    opacity,
    material: new THREE.MeshBasicMaterial({
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      opacity: 0,
    }),
  }))

  /** Attach an ellipsoid using one shared sphere geometry.
   * @param parent Mesh parent.
   * @param material Surface material.
   * @param position Center coordinates.
   * @param scale Ellipsoid radii.
   */
  function oval(parent, material, position, scale) {
    const object = new THREE.Mesh(ball, material)

    object.position.set(...position)

    object.scale.set(...scale)

    parent.add(object)

    return object
  }

  /** Attach a softly beveled solid panel.
   * @param parent Mesh parent.
   * @param material Surface material.
   * @param position Center coordinates.
   * @param size Panel dimensions.
   * @param radius Corner radius.
   */
  function box(parent, material, position, size, radius) {
    const object = new THREE.Mesh(
      new RoundedBoxGeometry(...size, 3, radius),
      material,
    )

    object.position.set(...position)

    parent.add(object)

    return object
  }

  /** Spread light a short distance around one surface strip.
   * @param strip Existing luminous mesh attached to the head, body or arm.
   */
  function lightStrip(strip) {
    strip.geometry.computeBoundingBox()
    const size = strip.geometry.boundingBox.getSize(new THREE.Vector3())

    for (const { width, material } of glowLayers) {
      const glow = new THREE.Mesh(strip.geometry, material)

      glow.scale.set(
        1 + width / (size.x * strip.scale.x),
        1 + width / (size.y * strip.scale.y),
        1,
      )

      strip.add(glow)
    }
  }

  box(root, trim, [0, -0.52, -0.015], [1.62, 1.05, 1.1], 0.42)

  box(root, shell, [0, -0.44, 0], [1.64, 1.04, 1.1], 0.43)
  const head = new THREE.Group()

  head.position.y = 0.58

  root.add(head)

  box(head, shell, [0, 0, 0], [2.02, 1.65, 1.2], 0.48)

  box(head, trim, [0, -0.12, 0.44], [1.84, 1.15, 0.51], 0.25)

  box(head, glass, [0, -0.12, 0.49], [1.65, 0.96, 0.44], 0.21)

  for (const x of [-0.39, -0.23]) {
    const strip = box(head, accent, [x, 0.54, 0.55], [0.075, 0.19, 0.05], 0.025)

    strip.rotation.z = -0.5

    strip.rotation.x = -0.42

    lightStrip(strip)
  }

  for (const side of [-1, 1]) {
    oval(head, shell, [side * 0.99, -0.12, 0.02], [0.17, 0.37, 0.29])
    const ear = oval(
      head,
      accent,
      [side * 1.105, -0.12, 0.14],
      [0.048, 0.28, 0.09],
    )

    ear.rotation.y = side * 0.46

    lightStrip(ear)

    const seam = box(
      root,
      accent,
      [side * 0.59, -0.65, 0.515],
      [0.07, 0.27, 0.06],
      0.025,
    )

    seam.rotation.z = -side * 0.4

    lightStrip(seam)

    oval(root, trim, [side * 0.43, -1.075, 0.15], [0.3, 0.15, 0.39])

    oval(root, shell, [side * 0.43, -1.025, 0.15], [0.3, 0.185, 0.39])

    lightStrip(
      oval(root, accent, [side * 0.43, -0.97, 0.495], [0.16, 0.033, 0.046]),
    )
  }
  const accessories = createPetAccessories(root)
  const arms = [-1, 1].map((side) => {
    const arm = new THREE.Group()

    arm.position.set(side * 0.75, -0.27, 0.11)

    arm.rotation.z = side * 0.28

    oval(arm, shell, [0, -0.26, 0], [0.225, 0.34, 0.23])

    lightStrip(oval(arm, accent, [0, -0.23, 0.11], [0.207, 0.051, 0.128]))

    root.add(arm)

    return arm
  })
  const antenna = new THREE.Group()

  antenna.position.set(0.59, 0.66, 0.1)

  antenna.rotation.z = -0.64

  oval(antenna, trim, [0, 0.01, 0], [0.224, 0.125, 0.18])

  oval(antenna, shell, [0, 0.22, 0], [0.075, 0.24, 0.075])

  oval(antenna, lamp, [0, 0.47, 0], [0.19, 0.19, 0.19])

  head.add(antenna)

  const screen = document.createElement('canvas')

  screen.width = 512

  screen.height = 240
  const paint = screen.getContext('2d')
  const texture = new THREE.CanvasTexture(screen)

  texture.colorSpace = THREE.SRGBColorSpace
  const face = new THREE.Mesh(
    new THREE.PlaneGeometry(1.59, 0.75),
    new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
    }),
  )

  face.position.set(0, -0.095, 0.716)

  head.add(face)
  const fire = new THREE.Group()

  fire.position.set(0.09, -0.25, 0.728)

  fire.visible = false

  head.add(fire)

  for (const [index, part] of fireAsset.shapes.entries()) {
    const shape = new THREE.Shape()

    for (const [command, x, y, x2, y2] of part.path) {
      if (command === 'M') {
        shape.moveTo((x - 3) / 44, (11 - y) / 44)
      } else if (command === 'Q') {
        shape.quadraticCurveTo(
          (x - 3) / 44,
          (11 - y) / 44,
          (x2 - 3) / 44,
          (11 - y2) / 44,
        )
      } else {
        shape.closePath()
      }
    }
    const flame = new THREE.Mesh(
      new THREE.ShapeGeometry(shape),
      new THREE.MeshBasicMaterial({
        color: part.color,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
        side: THREE.DoubleSide,
      }),
    )

    flame.position.z = index * 0.005

    flame.renderOrder = index + 1

    fire.add(flame)
  }
  let faceKey = ''

  /** Paint geometry from the native face catalogue into a reusable visor texture.
   * @param state Current animation pose.
   * @param color Selected eye and mouth color.
   * @param blinking Whether the blink is currently at its closed frame.
   */
  function expression(state, color, blinking = false) {
    const key = state + color + blinking

    if (faceKey === key) {
      return
    }

    faceKey = key
    const profile = faces[state] ?? faces.idle

    paint.setTransform(10, 0, 0, 8, -379, -365)

    paint.clearRect(37.9, 45.625, 51.2, 30)

    paint.lineJoin = 'round'

    paint.lineCap = 'round'

    paint.strokeStyle = color

    paint.fillStyle = color

    /** Draw one shared expression path.
     * @param commands Vector commands from faces.json.
     * @param eyes Whether the path uses eye-local coordinates.
     */
    function trace(commands, eyes) {
      paint.beginPath()

      for (const [command, x, y, x2, y2] of commands) {
        const position = (part) =>
          eyes ? (blinking ? 9 + (part - 9) * 0.14 : part) + 47 : part

        if (command === 'M') {
          paint.moveTo(x, position(y))
        } else if (command === 'L') {
          paint.lineTo(x, position(y))
        } else if (command === 'Q') {
          paint.quadraticCurveTo(x, position(y), x2, position(y2))
        } else {
          paint.closePath()
        }
      }
    }

    trace(profile.eyes, true)

    paint.lineWidth = blinking ? 2 : profile.eyeWidth

    paint.stroke()

    trace(profile.mouth, false)

    paint.lineWidth = 2.65

    if (profile.filled) {
      paint.fill()
    }

    paint.stroke()

    texture.needsUpdate = true
  }

  expression(pose, '#7CF5CA')

  return {
    root,
    head,
    arms,
    lamp,
    accent,
    glowLayers,
    fire,
    expression,
    texture,
    accessories,
  }
}
