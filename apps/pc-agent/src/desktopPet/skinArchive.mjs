import { crc32, inflateSync } from 'node:zlib'
import yauzl from 'yauzl'
import { desktopPetPoses } from '@coder/protocol/desktopPet'

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const poses = [...desktopPetPoses, 'success', 'error', 'punch'].join('|')
const frameName = new RegExp('^(' + poses + ')(?:/([0-9]{2,3}))?\\.png$')
const directoryName = new RegExp('^(' + poses + ')/$')
const maxExpandedBytes = 24 * 1024 * 1024

/** Validate the PNG container and compressed raster before any native window sees it.
 * @param bytes Complete PNG file contents.
 */
function pngPixels(bytes) {
  const invalid = () =>
    new Error('形象图片必须是完整的静态 PNG，边长不超过 2048 像素')

  if (
    bytes.length < 45 ||
    !bytes.subarray(0, 8).equals(signature) ||
    bytes.readUInt32BE(8) !== 13 ||
    bytes.toString('ascii', 12, 16) !== 'IHDR'
  ) {
    throw invalid()
  }
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  const depth = bytes[24]
  const mode = bytes[25]
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[mode]
  const depths = {
    0: [1, 2, 4, 8, 16],
    2: [8, 16],
    3: [1, 2, 4, 8],
    4: [8, 16],
    6: [8, 16],
  }[mode]

  if (
    !width ||
    !height ||
    width > 2048 ||
    height > 2048 ||
    !depths?.includes(depth) ||
    bytes[26] !== 0 ||
    bytes[27] !== 0 ||
    bytes[28] > 1
  ) {
    throw invalid()
  }
  const compressed = []

  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset)
    const end = offset + 8 + length
    const type = bytes.toString('ascii', offset + 4, offset + 8)

    if (
      end + 4 > bytes.length ||
      type === 'acTL' ||
      crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)
    ) {
      throw invalid()
    }

    if (type === 'IDAT') {
      compressed.push(bytes.subarray(offset + 8, end))
    }

    if (
      type === 'IEND' &&
      length === 0 &&
      end + 4 === bytes.length &&
      compressed.length
    ) {
      const interlaced = bytes[28] === 1
      const passes = interlaced
        ? [
            [0, 0, 8, 8],
            [4, 0, 8, 8],
            [0, 4, 4, 8],
            [2, 0, 4, 4],
            [0, 2, 2, 4],
            [1, 0, 2, 2],
            [0, 1, 1, 2],
          ]
        : [[0, 0, 1, 1]]
      const strides = passes.map(([x, y, dx, dy]) => ({
        rows: width > x ? Math.max(0, Math.ceil((height - y) / dy)) : 0,
        stride:
          1 +
          Math.ceil(
            (Math.max(0, Math.ceil((width - x) / dx)) * channels * depth) / 8,
          ),
      }))
      const expected = strides.reduce(
        (sum, { rows, stride }) => sum + rows * stride,
        0,
      )

      try {
        const raster = inflateSync(Buffer.concat(compressed), {
          maxOutputLength: expected,
        })

        if (raster.length !== expected) {
          throw invalid()
        }
        let offset = 0

        for (const { rows, stride } of strides) {
          for (let row = 0; row < rows; row++) {
            if (raster[offset] > 4) {
              throw invalid()
            }

            offset += stride
          }
        }
      } catch {
        throw invalid()
      }

      return width * height
    }

    offset = end + 4
  }
  throw invalid()
}

/** Read a bounded ZIP with only known frame names. Never extract archive paths.
 * @param bytes Complete animation package.
 */
function zipEntries(bytes) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(
      bytes,
      { lazyEntries: true, strictFileNames: true },
      (error, zip) => {
        if (error) {
          reject(error)

          return
        }
        const entries = new Map()
        let expanded = 0
        /** Close the archive when validation or decoding fails.
         * @param cause First error while opening or reading the ZIP.
         */
        function fail(cause) {
          zip.close()

          reject(cause)
        }

        zip.once('error', fail)

        zip.once('end', () => resolve(entries))

        zip.on('entry', (entry) => {
          const name = entry.fileName

          if (directoryName.test(name) && entry.uncompressedSize === 0) {
            zip.readEntry()

            return
          }

          expanded += entry.uncompressedSize

          if (
            (!frameName.test(name) && name !== 'manifest.json') ||
            entries.has(name) ||
            entries.size >= 61 ||
            expanded > maxExpandedBytes ||
            !entry.uncompressedSize ||
            (name === 'manifest.json' && entry.uncompressedSize > 1024)
          ) {
            fail(new Error('动画套件包含重复、过大或不支持的文件'))

            return
          }

          zip.openReadStream(entry, async (cause, stream) => {
            if (cause) {
              fail(cause)

              return
            }

            try {
              const chunks = []

              for await (const chunk of stream) {
                chunks.push(chunk)
              }
              const content = Buffer.concat(chunks)

              if (crc32(content) !== entry.crc32) {
                throw new Error('动画套件校验失败')
              }

              entries.set(name, content)

              zip.readEntry()
            } catch (cause) {
              fail(cause)
            }
          })
        })

        if (zip.entryCount > 71) {
          fail(new Error('动画套件最多包含 60 帧'))
        } else {
          zip.readEntry()
        }
      },
    )
  })
}

/** Turn user-supplied files into validated state tracks in numeric frame order.
 * @param kind Uploaded format.
 * @param bytes Complete file contents.
 */
export async function readPetSkin(kind, bytes) {
  if (kind === 'png') {
    pngPixels(bytes)

    return { fps: 8, tracks: new Map([['idle', [bytes]]]) }
  }
  const entries = await zipEntries(bytes)
  const tracks = new Map()
  let fps = 8
  let pixels = 0

  for (const [name, data] of entries) {
    if (name === 'manifest.json') {
      fps = JSON.parse(data.toString('utf8'))?.fps

      if (!Number.isInteger(fps) || fps < 4 || fps > 24) {
        throw new Error('动画帧率须为 4 到 24 的整数')
      }
      continue
    }
    const [, nameInKit, index] = frameName.exec(name)
    const state =
      nameInKit === 'success'
        ? 'happy'
        : nameInKit === 'error'
          ? 'sad'
          : nameInKit
    const frames = tracks.get(state) ?? new Map()
    const frame = Number(index || 0)

    if (
      frames.has(frame) ||
      (index && frame === 0) ||
      (frames.size && (frames.has(0) || !index))
    ) {
      throw new Error('同一状态请使用单张 PNG 或编号帧序列')
    }

    pixels += pngPixels(data)

    if (pixels > 24 * 1024 * 1024) {
      throw new Error('动画套件的图片像素总量过大，请减少图片尺寸或帧数')
    }

    frames.set(frame, data)

    tracks.set(state, frames)
  }

  if (!tracks.has('idle')) {
    throw new Error('动画套件需要 idle.png 或 idle/01.png 等待机帧')
  }

  // Older kits can still be installed. Only keep frames for supported poses.
  tracks.delete('punch')

  return {
    fps,
    tracks: new Map(
      [...tracks].map(([state, frames]) => [
        state,
        [...frames]
          .sort(([left], [right]) => left - right)
          .map(([, value]) => value),
      ]),
    ),
  }
}
