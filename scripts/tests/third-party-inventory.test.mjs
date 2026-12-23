import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { thirdPartyInventory } from '../third-party-inventory.mjs'

test('许可清单覆盖传递、开发和平台依赖，保留来源且不猜测缺失许可', (context) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-licenses-'))

  context.after(() => rmSync(root, { recursive: true, force: true }))
  const files = [
    'package-lock.json',
    'apps/mobile/package-lock.json',
    'apps/relay-server/package-lock.json',
    'scripts/embedding-runtime/package-lock.json',
    'scripts/release-dependencies/package-lock.json',
  ]

  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true })

    writeFileSync(
      join(root, file),
      JSON.stringify({
        packages: {
          '': { name: 'workspace', version: '1.0.0' },
          'node_modules/local': { link: true, resolved: '../local' },
          'node_modules/@scope/direct': {
            version: '1.0.0',
            license: 'MIT',
            dev: true,
          },
          'node_modules/@scope/direct/node_modules/nested': {
            version: '2.0.0',
          },
          'node_modules/platform': {
            version: '3.0.0',
            license: 'EPL-2.0 OR GPL-3.0-or-later',
            optional: true,
          },
          'node_modules/alias': {
            name: 'real-package',
            version: '4.0.0',
            license: 'Apache-2.0',
          },
        },
      }),
    )
  }
  const result = thirdPartyInventory(root)

  assert.deepEqual(thirdPartyInventory(root), result)

  assert.equal(result.packages.length, 4)

  assert.deepEqual(
    result.lockfiles.map((lock) => lock.file),
    files,
  )

  for (const item of result.packages) {
    assert.equal(item.locations.length, 5)
  }

  assert.equal(
    result.packages.find((item) => item.name === 'nested').license,
    'UNSPECIFIED',
  )

  assert.equal(
    result.packages.find((item) => item.name === 'platform').license,
    'EPL-2.0 OR GPL-3.0-or-later',
  )

  assert.ok(result.packages.some((item) => item.name === '@scope/direct'))

  assert.ok(result.packages.some((item) => item.name === 'real-package'))

  assert.equal(
    result.lockfiles[0].sha256,
    createHash('sha256')
      .update(readFileSync(join(root, files[0])))
      .digest('hex'),
  )

  const sameLock =
    JSON.stringify(
      JSON.parse(readFileSync(join(root, files[0]), 'utf8')),
      null,
      2,
    ) + '\n'

  writeFileSync(join(root, files[0]), sameLock)
  const lfInventory = thirdPartyInventory(root)

  writeFileSync(join(root, files[0]), sameLock.replaceAll('\n', '\r\n'))

  assert.deepEqual(thirdPartyInventory(root), lfInventory)

  writeFileSync(
    join(root, files[0]),
    JSON.stringify({
      packages: { 'node_modules/nested': { version: '5.0.0', license: 'MIT' } },
    }),
  )
  const updated = thirdPartyInventory(root)

  assert.notEqual(updated.lockfiles[0].sha256, result.lockfiles[0].sha256)

  assert.equal(
    updated.packages.filter((item) => item.name === 'nested').length,
    2,
  )

  rmSync(join(root, files[0]))

  assert.throws(() => thirdPartyInventory(root), { code: 'ENOENT' })
})
