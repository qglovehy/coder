import { attachmentLimits } from '@coder/protocol/attachments'
import type { RichTextGeneratedImage } from './richTextEditor'

export interface ImageTransform {
  src: string
  sharpen: boolean
  direction: 'rows' | 'columns'
  count: number
}

/** 温和增强边缘，保留透明度和原始尺寸。
 * @param context 正在处理的图片画布。
 * @param width 原图宽度。
 * @param height 原图高度。
 */
function sharpenImage(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
) {
  const image = context.getImageData(0, 0, width, height)
  const original = new Uint8ClampedArray(image.data)
  const stride = width * 4

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const offset = y * stride + x * 4

      for (let channel = 0; channel < 3; channel++) {
        const index = offset + channel
        const neighbors =
          original[index - stride] +
          original[index + stride] +
          original[index - 4] +
          original[index + 4]
        const center = original[index]

        image.data[index] = center + (center - neighbors / 4) * 0.65
      }
    }
  }

  context.putImageData(image, 0, 0)
}

/** 对正文原图锐化或等分，返回可保存的独立图片文件。
 * @param transform 已校验的原图及处理参数。
 */
export async function transformFormatImage(transform: ImageTransform) {
  const picture = new Image()

  picture.src = transform.src

  await picture.decode()
  const { naturalWidth: width, naturalHeight: height } = picture
  const rows = transform.direction === 'rows'
  const length = rows ? height : width

  if (length < transform.count || width * height > 16_000_000) {
    throw new Error('原图尺寸不适合本次裁切或锐化')
  }

  const source = document.createElement('canvas')
  const part = document.createElement('canvas')

  source.width = width

  source.height = height

  try {
    const context = source.getContext('2d', {
      willReadFrequently: transform.sharpen,
    })
    const output = part.getContext('2d')

    if (!context || !output) {
      throw new Error('当前设备无法处理图片')
    }

    context.drawImage(picture, 0, 0)

    if (transform.sharpen) {
      sharpenImage(context, width, height)
    }

    const images: RichTextGeneratedImage[] = []

    for (let index = 0; index < transform.count; index++) {
      const start = Math.floor((index * length) / transform.count)
      const end = Math.floor(((index + 1) * length) / transform.count)

      part.width = rows ? width : end - start

      part.height = rows ? end - start : height

      output.drawImage(
        source,
        rows ? 0 : start,
        rows ? start : 0,
        part.width,
        part.height,
        0,
        0,
        part.width,
        part.height,
      )
      const data = part.toDataURL('image/png').split(',')[1]
      const padding = data?.endsWith('==') ? 2 : data?.endsWith('=') ? 1 : 0
      const size = ((data?.length ?? 0) * 3) / 4 - padding

      if (!data || size > attachmentLimits.fileBytes) {
        throw new Error('处理后的图片为空或超过 20 MB')
      }

      images.push({
        data,
        size,
        name: '处理图片 ' + (index + 1) + '.png',
        mime: 'image/png',
      })
    }

    return images
  } finally {
    source.width = 0

    part.width = 0
  }
}
