import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import {
  projectRoot,
  privateConfigAnchor,
  privateConfigDirectory,
  privateConfigLocation,
} from '../../config/local.mjs'

test('CodeR 使用独立应用、配置和包标识，交付入口均指向真实新文件', () => {
  const manifest = JSON.parse(
    readFileSync(join(projectRoot, 'apps/mobile/src/manifest.json'), 'utf8'),
  )
  const metadata = JSON.parse(
    readFileSync(join(projectRoot, 'package.json'), 'utf8'),
  )

  assert.equal(metadata.name, 'coder')

  assert.equal(manifest.name, 'CodeR')

  assert.equal(manifest.h5.title, 'CodeR')

  assert.equal(
    manifest['app-plus'].distribute.android.packagename,
    'com.coder.app',
  )

  assert.equal(manifest['app-plus'].distribute.ios.appid, 'com.coder.app')

  const anchor = join(homedir(), '.coder')

  assert.equal(privateConfigAnchor({}), anchor)

  assert.equal(
    privateConfigDirectory({}),
    privateConfigLocation(anchor)?.target ?? anchor,
  )

  for (const name of readdirSync(projectRoot).filter((value) =>
    new RegExp('^(?:Start|Pack|Update|Uninstall)-').test(value),
  )) {
    assert.match(name, new RegExp('-CodeR(?:[.-])'))
  }

  const files = JSON.parse(
    readFileSync(join(projectRoot, 'scripts/delivery-files.json'), 'utf8'),
  )

  for (const name of files) {
    assert.ok(existsSync(join(projectRoot, name)), name)
  }

  for (const name of [
    'Start-CodeR.vbs',
    'Start-CodeR.command',
    'Uninstall-CodeR.vbs',
  ]) {
    assert.ok(files.includes(name), name)
  }
})
