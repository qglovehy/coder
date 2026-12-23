import * as THREE from 'three'
import { desktopPetUnknownEnergyColor } from '@coder/protocol/desktopPet'
import accessories from '../../../../../scripts/desktop-pet/accessories.json'

/** Fit the shared vector accessories to the front of the preview rig.
 * @param root Character group that follows the current posture.
 */
export function createPetAccessories(root) {
  let energy

  /** Attach an accessory with a small depth offset between its layers.
   * @param name Accessory from the shared vector assets.
   * @param origin Shared vector coordinates for the center.
   * @param position Placement on the 3D rig.
   * @param scale Rig units per vector unit.
   */
  function attach(name, origin, position, scale) {
    const [cx, cy] = origin
    const group = new THREE.Group()

    group.position.set(...position)

    for (const [index, part] of accessories[name].entries()) {
      const shape = new THREE.Shape()

      for (const [command, x, y, x2, y2] of part.path) {
        const px = (x - cx) * scale
        const py = (cy - y) * scale

        if (command === 'M') {
          shape.moveTo(px, py)
        } else if (command === 'L') {
          shape.lineTo(px, py)
        } else if (command === 'Q') {
          shape.quadraticCurveTo(px, py, (x2 - cx) * scale, (cy - y2) * scale)
        } else {
          shape.closePath()
        }
      }
      const hasAlpha = part.color.length === 9
      const material = new THREE.MeshBasicMaterial({
        color:
          part.color === 'energy'
            ? desktopPetUnknownEnergyColor
            : hasAlpha
              ? '#' + part.color.slice(3)
              : part.color,
        opacity: hasAlpha ? parseInt(part.color.slice(1, 3), 16) / 255 : 1,
        transparent: hasAlpha,
        depthWrite: !hasAlpha,
        toneMapped: false,
      })

      if (part.color === 'energy') {
        energy = material
      }
      const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape, 16), material)

      mesh.position.z = index * 0.002

      group.add(mesh)
    }

    root.add(group)

    return group
  }

  attach('core', [63, 94], [0, -0.46, 0.554], 1 / 33)
  const chargingBolt = attach('charging', [63, 94], [0, -0.46, 0.56], 1 / 33)

  chargingBolt.visible = false
  const pillow = attach('pillow', [63, 51], [0, 0.57, -0.61], 1 / 36)
  const blanket = attach('blanket', [63, 106], [0, -0.87, 0.64], 1 / 34)

  return { energy, chargingBolt, pillow, blanket }
}
