import assert from 'node:assert/strict'
import test from 'node:test'
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  unlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { setDeliveryPermissions } from '../finalize-delivery.mjs'
import { verifyDelivery } from '../prepare-delivery.mjs'
import { exportSource } from '../export-source.mjs'
import { projectRoot } from '../../config/local.mjs'
import { readPetSkin } from '../../apps/pc-agent/src/desktopPet/skinArchive.mjs'

/** 生成只含空文件的标准 ZIP，测试交付权限时不创建或执行真实安装包。
 * @param names 压缩包中的目录和空文件路径。
 */
function archive(names) {
  const locals = []
  const records = []
  let offset = 0

  for (const name of names) {
    const encoded = Buffer.from(name)
    const local = Buffer.alloc(30 + encoded.length)
    const record = Buffer.alloc(46 + encoded.length)

    local.writeUInt32LE(0x04034b50)

    local.writeUInt16LE(20, 4)

    local.writeUInt16LE(0x800, 6)

    local.writeUInt16LE(encoded.length, 26)

    encoded.copy(local, 30)

    record.writeUInt32LE(0x02014b50)

    record.writeUInt16LE(20, 4)

    record.writeUInt16LE(20, 6)

    record.writeUInt16LE(0x800, 8)

    record.writeUInt16LE(encoded.length, 28)

    record.writeUInt32LE(offset, 42)

    encoded.copy(record, 46)

    locals.push(local)

    records.push(record)

    offset += local.length
  }
  const directory = Buffer.concat(records)
  const end = Buffer.alloc(22)

  end.writeUInt32LE(0x06054b50)

  end.writeUInt16LE(names.length, 8)

  end.writeUInt16LE(names.length, 10)

  end.writeUInt32LE(directory.length, 12)

  end.writeUInt32LE(offset, 16)

  return { bytes: Buffer.concat([...locals, directory, end]), offset }
}

/** 在隔离临时目录保存测试 ZIP，并在结束时核对清理边界。
 * @param context 测试生命周期。
 * @param bytes 只含测试空文件的压缩包内容。
 */
function fixture(context, bytes) {
  const root = mkdtempSync(join(tmpdir(), 'coder-delivery-test-'))
  const path = join(root, 'fixture.zip')

  writeFileSync(path, bytes)

  context.after(() => {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

    rmSync(root, { recursive: true, force: true })
  })

  return path
}

test('实际项目源码导出包含完整启动脚本与共用清单，缺少 scripts 时阻止交付', async (context) => {
  const root = dirname(fixture(context, Buffer.alloc(0)))
  const destination = join(root, 'export')

  exportSource(destination, projectRoot, join(root, 'private'))

  assert.ok(verifyDelivery(destination).requiredFiles > 0)

  for (const name of [
    'LICENSE',
    'NOTICE',
    'THIRD_PARTY_NOTICES.md',
    'third-party/npm-inventory.json',
  ]) {
    assert.deepEqual(
      readFileSync(join(destination, name)),
      readFileSync(join(projectRoot, name)),
    )
  }

  assert.match(
    readFileSync(join(destination, 'scripts/show-installer.ps1'), 'utf8'),
    new RegExp('Assert-InstallerFiles'),
  )
  const petSample = 'scripts/desktop-pet/xiaoma.zip'
  const exportedSample = readFileSync(join(destination, petSample))

  assert.deepEqual(exportedSample, readFileSync(join(projectRoot, petSample)))

  const sample = await readPetSkin('zip', exportedSample)

  assert.ok(sample.tracks.get('idle')?.length)

  const remote = JSON.parse(
    readFileSync(join(destination, 'config/remote.json'), 'utf8'),
  )

  assert.equal(remote.relayEnabled, false)

  assert.equal(remote.relayUrl, '')

  const scripts = resolve(destination, 'scripts')

  assert.ok(scripts.startsWith(resolve(root) + sep))

  rmSync(scripts, { recursive: true })

  assert.throws(
    () => verifyDelivery(destination),
    new RegExp('交付文件缺失[\\s\\S]*scripts\\/show-installer\\.ps1'),
  )
})

test('交付完整性检查逐项拒绝缺少的入口、运行环境辅助脚本和安装页资源', (context) => {
  const root = dirname(fixture(context, Buffer.alloc(0)))
  const required = JSON.parse(
    readFileSync(new URL('../delivery-files.json', import.meta.url), 'utf8'),
  )

  for (const name of required) {
    const path = join(root, name)

    mkdirSync(dirname(path), { recursive: true })

    writeFileSync(path, 'fixture-only')
  }

  assert.equal(verifyDelivery(root).requiredFiles, required.length)

  for (const name of [
    'Start-CodeR.vbs',
    'scripts/show-installer.ps1',
    'scripts/setup-runtime.ps1',
    'scripts/installer/installer.js',
  ]) {
    unlinkSync(join(root, name))

    assert.throws(
      () => verifyDelivery(root),
      (error) => error.message.includes(name),
    )

    writeFileSync(join(root, name), 'fixture-only')
  }
})

test('交付包的 Mac 启动器和双架构 Node 可执行，普通源码保持普通文件权限', (context) => {
  const names = [
    'CodeR/',
    'CodeR/Start-CodeR.command',
    'CodeR/runtime/node-darwin-arm64/node',
    'CodeR/runtime/node-darwin-x64/node',
    'CodeR/runtime/node/node.exe',
    'CodeR/runtime/grok/linux-x64/grok',
    'CodeR/runtime/grok/linux-arm64/grok',
    'CodeR/runtime/grok/darwin-x64/grok',
    'CodeR/runtime/grok/darwin-arm64/grok',
    'CodeR/runtime/grok/win32-x64/grok.exe',
    'CodeR/runtime/grok/manifest.json',
    'CodeR/scripts/installer.js',
  ]
  const { bytes, offset } = archive(names)
  const path = fixture(context, bytes)

  assert.equal(setDeliveryPermissions(path).files, names.length)
  const updated = readFileSync(path)
  let cursor = offset
  const modes = []

  for (const name of names) {
    assert.equal(updated[cursor + 5], 3)

    modes.push(updated.readUInt32LE(cursor + 38) >>> 16)

    cursor += 46 + Buffer.byteLength(name)
  }

  assert.deepEqual(
    modes,
    [
      0o40755, 0o100755, 0o100755, 0o100755, 0o100644, 0o100755, 0o100755,
      0o100755, 0o100755, 0o100644, 0o100644, 0o100644,
    ],
  )

  assert.deepEqual(updated.subarray(0, offset), bytes.subarray(0, offset))

  assert.deepEqual(updated.subarray(-22), bytes.subarray(-22))
})

test('交付包损坏或超过当前 ZIP 目录限制时拒绝修改原文件', (context) => {
  const { bytes, offset } = archive(['CodeR/main.js'])
  const corrupt = Buffer.from(bytes)

  corrupt.writeUInt32LE(0, offset)
  const zip64 = Buffer.from(bytes)

  zip64.writeUInt16LE(65535, zip64.length - 12)

  for (const content of [Buffer.from('invalid'), corrupt, zip64]) {
    const path = fixture(context, content)

    assert.throws(
      () => setDeliveryPermissions(path),
      new RegExp('无效|损坏|不支持'),
    )

    assert.deepEqual(readFileSync(path), content)
  }
})
