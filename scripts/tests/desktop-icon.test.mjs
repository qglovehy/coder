import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'
import sharp from 'sharp'

const workspace = fileURLToPath(new URL('../../', import.meta.url))
const asset = new URL('../assets/', import.meta.url)

/** 解码 PNG，供尺寸、透明度与缩放质量检查使用。
 * @param png PNG 文件内容。
 * @param size 图像边长。
 */
function pngPixels(png, size) {
  return new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><image width="${size}" height="${size}" href="data:image/png;base64,${png.toString('base64')}"/></svg>`,
  ).render().pixels
}

/** 检查图标尺寸、白色实底及云朵实体，确保桌面缩放后不退化为镂空线框。
 * @param png 图标容器内的 PNG 内容。
 * @param size 预期像素尺寸。
 */
function assertPng(png, size) {
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')

  assert.equal(png.readUInt32BE(16), size)

  assert.equal(png.readUInt32BE(20), size)

  assert.equal(png[25], 6)

  const pixels = pngPixels(png, size)
  const offset = (Math.floor(size / 32) * size + Math.floor(size / 2)) * 4
  const background = [...pixels.subarray(offset, offset + 4)]

  assert.ok(background.slice(0, 3).every((channel) => channel >= 245))

  assert.equal(background[3], 255)
  const cloud = (Math.floor(size * 0.4) * size + Math.floor(size * 0.6)) * 4

  assert.ok(pixels[cloud + 2] > pixels[cloud] + 70)

  assert.equal(pixels[cloud + 3], 255)
  const phone = (Math.floor(size * 0.7) * size + Math.floor(size * 0.79)) * 4
  const left = (Math.floor(size * 0.7) * size + Math.floor(size * 0.19)) * 4

  assert.ok(
    pixels[phone] < 50 && pixels[phone + 1] < 90,
    '手机深色屏幕必须位于右侧',
  )

  assert.ok(
    [...pixels.subarray(left, left + 3)].every((channel) => channel > 230),
    '左侧不再保留手机',
  )
}

test('Windows 和 Mac 图标采用白色实底，包含桌面缩放与 Retina 尺寸', () => {
  const ico = readFileSync(new URL('coder-logo.ico', asset))

  assert.equal(ico.readUInt16LE(0), 0)

  assert.equal(ico.readUInt16LE(2), 1)
  const sizes = []

  for (let index = 0; index < ico.readUInt16LE(4); index++) {
    const entry = 6 + index * 16
    const size = ico[entry] || 256
    const length = ico.readUInt32LE(entry + 8)
    const offset = ico.readUInt32LE(entry + 12)

    assertPng(ico.subarray(offset, offset + length), size)

    sizes.push(size)
  }

  assert.deepEqual(
    sizes,
    [
      16, 20, 24, 32, 40, 48, 60, 64, 72, 80, 84, 96, 108, 120, 128, 144, 160,
      192, 224, 256,
    ],
  )
  const icns = readFileSync(new URL('coder-logo.icns', asset))

  assert.equal(icns.subarray(0, 4).toString(), 'icns')

  assert.equal(icns.readUInt32BE(4), icns.length)
  const macSizes = new Map([
    ['icp4', 16],
    ['icp5', 32],
    ['icp6', 64],
    ['ic07', 128],
    ['ic08', 256],
    ['ic09', 512],
    ['ic10', 1024],
  ])
  let offset = 8

  while (offset < icns.length) {
    const type = icns.subarray(offset, offset + 4).toString()
    const length = icns.readUInt32BE(offset + 4)

    assertPng(icns.subarray(offset + 8, offset + length), macSizes.get(type))

    macSizes.delete(type)

    offset += length
  }

  assert.equal(offset, icns.length)

  assert.equal(macSizes.size, 0)
})

test('桌面原图独立于手机图标，连接线从云终端下方连向右侧手机', async () => {
  const desktop = readFileSync(new URL('coder-desktop.png', asset))
  const mobile = readFileSync(
    new URL('../../apps/mobile/static/icon.png', import.meta.url),
  )

  assert.notDeepEqual(desktop, mobile)
  const size = 48
  const pixels = pngPixels(
    await sharp(desktop).resize(size, size).png().toBuffer(),
    size,
  )
  let connectionPixels = 0

  for (let y = 32; y < 38; y++) {
    for (let x = 22; x < 34; x++) {
      const offset = (y * size + x) * 4

      if (
        pixels[offset] < 130 &&
        pixels[offset + 1] > 140 &&
        pixels[offset + 2] > 180
      ) {
        connectionPixels++
      }
    }
  }

  assert.ok(connectionPixels >= 8, '缩小后必须保留可识别的青色连接线')
})

test('桌面 48 像素图标保留桌面专用原图的边缘细节，避免缩放锯齿', async () => {
  const ico = readFileSync(new URL('coder-logo.ico', asset))
  const reference = pngPixels(
    await sharp(readFileSync(new URL('coder-desktop.png', asset)))
      .resize(48, 48, { kernel: sharp.kernel.lanczos3 })
      .png()
      .toBuffer(),
    48,
  )
  let actual

  for (let index = 0; index < ico.readUInt16LE(4); index++) {
    const entry = 6 + index * 16

    if (ico[entry] === 48) {
      const offset = ico.readUInt32LE(entry + 12)

      actual = pngPixels(
        ico.subarray(offset, offset + ico.readUInt32LE(entry + 8)),
        48,
      )
    }
  }

  assert.ok(actual, '必须包含独立的 48 像素桌面图标')
  let difference = 0
  let channels = 0

  // 排除桌面圆角区域，与独立原图的高质量缩小结果比较主体及边缘细节。
  for (let y = 8; y < 40; y++) {
    for (let x = 4; x < 44; x++) {
      for (let channel = 0; channel < 3; channel++) {
        const offset = (y * 48 + x) * 4 + channel

        difference += Math.abs(actual[offset] - reference[offset])

        channels++
      }
    }
  }

  assert.ok(
    difference / channels < 3,
    `小尺寸图标偏离清晰参考图：平均色差 ${difference / channels}`,
  )
})

test(
  'Windows 快捷方式直接指向安装目录入口，保留白底图标并兼容重复安装与图标升级',
  {
    skip: process.platform !== 'win32',
  },
  (context) => {
    const desktop = mkdtempSync(join(tmpdir(), 'coder-icon desktop-'))
    const installation = join(desktop, '中文安装 with spaces')
    const icons = join(installation, 'scripts/assets')
    const sourceIcon = readFileSync(new URL('coder-logo.ico', asset))

    mkdirSync(icons, { recursive: true })

    writeFileSync(join(installation, 'Start-CodeR.vbs'), '')

    writeFileSync(join(icons, 'coder-logo.ico'), sourceIcon)

    context.after(() => {
      assert.ok(resolve(desktop).startsWith(resolve(tmpdir()) + sep))

      rmSync(desktop, { recursive: true, force: true })
    })
    const reader = join(desktop, 'read-shortcut.ps1')

    writeFileSync(
      reader,
      `param([string]$Link)
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($Link)
@{ Icon = $shortcut.IconLocation; Arguments = $shortcut.Arguments; Target = $shortcut.TargetPath; WorkingDirectory = $shortcut.WorkingDirectory } | ConvertTo-Json -Compress
`,
    )

    let previousIcon

    for (let attempt = 0; attempt < 3; attempt++) {
      // 容器尾部填充模拟文件更新，确保新内容不会复用旧缓存路径。
      const currentIcon =
        attempt === 2
          ? Buffer.concat([sourceIcon, Buffer.from([0])])
          : sourceIcon

      if (attempt === 2) {
        writeFileSync(join(icons, 'coder-logo.ico'), currentIcon)
      }

      execFileSync('powershell.exe', [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(workspace, 'scripts/install-desktop-shortcut.ps1'),
        '-Workspace',
        installation,
        '-Desktop',
        desktop,
      ])
      const shortcut = JSON.parse(
        execFileSync(
          'powershell.exe',
          ['-NoProfile', '-File', reader, '-Link', join(desktop, 'CodeR.lnk')],
          { encoding: 'utf8' },
        ),
      )

      const version = createHash('sha256')
        .update(currentIcon)
        .digest('hex')
        .slice(0, 16)
      const expectedIcon = join(icons, `coder-desktop-${version}.ico`)

      assert.equal(
        shortcut.Icon.toLowerCase(),
        (expectedIcon + ',0').toLowerCase(),
      )

      assert.deepEqual(readFileSync(expectedIcon), currentIcon)

      if (attempt === 1) {
        assert.equal(shortcut.Icon, previousIcon)
      }

      if (attempt === 2) {
        assert.notEqual(shortcut.Icon, previousIcon)
      }

      previousIcon = shortcut.Icon

      assert.equal(shortcut.Arguments, '--open')

      assert.equal(
        resolve(shortcut.Target).toLowerCase(),
        join(installation, 'Start-CodeR.vbs').toLowerCase(),
      )

      assert.equal(resolve(shortcut.WorkingDirectory), resolve(installation))
    }

    // 使用无副作用的临时脚本验证 Shell 实际启动 .lnk 时仍传入 --open 和安装工作目录。
    writeFileSync(
      join(installation, 'Start-CodeR.vbs'),
      `Option Explicit
Dim files, shell, output
Set files = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
Set output = files.CreateTextFile(files.BuildPath(files.GetParentFolderName(WScript.ScriptFullName), "shortcut-launch.txt"), True, True)
output.WriteLine WScript.Arguments.Count
If WScript.Arguments.Count > 0 Then output.WriteLine WScript.Arguments(0)
output.WriteLine shell.CurrentDirectory
output.Close
`,
    )
    const opener = join(desktop, 'open-shortcut.ps1')

    writeFileSync(
      opener,
      `param([string]$Link)
$ErrorActionPreference = 'Stop'
Start-Process -FilePath $Link -WindowStyle Hidden -Wait
`,
    )

    execFileSync(
      'powershell.exe',
      ['-NoProfile', '-File', opener, '-Link', join(desktop, 'CodeR.lnk')],
      { timeout: 10000, windowsHide: true },
    )
    const launched = readFileSync(
      join(installation, 'shortcut-launch.txt'),
      'utf16le',
    )
      .replace(new RegExp('^\\uFEFF'), '')
      .trim()
      .split(new RegExp('\\r?\\n'))

    assert.deepEqual(launched, ['1', '--open', installation])
  },
)
