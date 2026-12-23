/** 编码 UTF-8，兼容未提供 TextEncoder 的 App 运行环境。
 * @param text 会话内容或导出文件名。
 */
export function exportUtf8(text: string) {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text)
  }
  const bytes: number[] = []

  for (const character of text) {
    let point = character.codePointAt(0)!

    if (point >= 0xd800 && point <= 0xdfff) {
      point = 0xfffd
    }

    if (point < 0x80) {
      bytes.push(point)
    } else if (point < 0x800) {
      bytes.push(0xc0 | (point >> 6), 0x80 | (point & 0x3f))
    } else if (point < 0x10000) {
      bytes.push(
        0xe0 | (point >> 12),
        0x80 | ((point >> 6) & 0x3f),
        0x80 | (point & 0x3f),
      )
    } else {
      bytes.push(
        0xf0 | (point >> 18),
        0x80 | ((point >> 12) & 0x3f),
        0x80 | ((point >> 6) & 0x3f),
        0x80 | (point & 0x3f),
      )
    }
  }

  return Uint8Array.from(bytes)
}

const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte

  for (let bit = 0; bit < 8; bit++) {
    value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0)
  }

  return value >>> 0
})

/** 生成浏览器与 App 均可读的标准 ZIP，不依赖原生压缩库。
 * @param files 已限制总量、使用安全相对路径的文件。
 */
export function exportZip(files: { name: string; data: Uint8Array }[]) {
  const local: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  let directoryBytes = 0

  for (const file of files) {
    const name = exportUtf8(file.name)
    let crc = 0xffffffff

    for (const byte of file.data) {
      crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff]
    }

    crc = (crc ^ 0xffffffff) >>> 0
    const header = new Uint8Array(30 + name.length)
    const view = new DataView(header.buffer)

    view.setUint32(0, 0x04034b50, true)

    view.setUint16(4, 20, true)

    view.setUint16(6, 0x0800, true)

    view.setUint16(12, 33, true)

    view.setUint32(14, crc, true)

    view.setUint32(18, file.data.length, true)

    view.setUint32(22, file.data.length, true)

    view.setUint16(26, name.length, true)

    header.set(name, 30)

    local.push(header, file.data)

    const entry = new Uint8Array(46 + name.length)
    const record = new DataView(entry.buffer)

    record.setUint32(0, 0x02014b50, true)

    record.setUint16(4, 20, true)

    entry.set(header.subarray(4, 28), 6)

    record.setUint32(42, offset, true)

    entry.set(name, 46)

    central.push(entry)

    directoryBytes += entry.length

    offset += header.length + file.data.length
  }
  const end = new Uint8Array(22)
  const view = new DataView(end.buffer)

  view.setUint32(0, 0x06054b50, true)

  view.setUint16(8, files.length, true)

  view.setUint16(10, files.length, true)

  view.setUint32(12, directoryBytes, true)

  view.setUint32(16, offset, true)

  const output = new Uint8Array(offset + directoryBytes + end.length)
  let cursor = 0

  for (const part of [...local, ...central, end]) {
    output.set(part, cursor)

    cursor += part.length
  }

  return output
}
