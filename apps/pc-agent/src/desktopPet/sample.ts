import { desktopDirectory } from '../services/DesktopDirectory'
import { constants, existsSync } from 'node:fs'
import { copyFile, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { projectRoot } from '../../../../config/local.mjs'

const bundledSample = join(projectRoot, 'scripts', 'desktop-pet', 'xiaoma.zip')

/** Check whether the offline ZIP was supplied with this installation. */
export function hasDesktopPetSample() {
  return existsSync(bundledSample)
}

/** Copy the offline sample to the desktop without overwriting another file.
 * @param directory Optional desktop directory for an isolated test.
 */
export async function saveDesktopPetSample(directory?: string) {
  try {
    const desktop = directory ?? (await desktopDirectory())

    if (!desktop) {
      throw new Error('桌面目录不可用')
    }
    const sample = await readFile(bundledSample)

    for (let number = 1; ; number++) {
      const name = number === 1 ? '小码.zip' : '小码 (' + number + ').zip'
      const path = join(desktop, name)

      try {
        await copyFile(bundledSample, path, constants.COPYFILE_EXCL)

        return { name }
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw cause
        }
      }
      const existing = await stat(path).catch(() => undefined)

      if (
        existing?.isFile() &&
        existing.size === sample.length &&
        (await readFile(path).catch(() => undefined))?.equals(sample)
      ) {
        return { name }
      }
    }
  } catch (cause) {
    console.warn('桌面宠物样例保存失败', cause)
    throw new Error('无法将小码样例保存到电脑桌面')
  }
}
