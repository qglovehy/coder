import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { runDesktopAction } from '../computer-use.mjs'

test('真实 macOS 通过系统框架截屏、并发动作互斥，图片可供各 CLI 和 APP 读取', async (context) => {
  assert.equal(
    process.platform,
    'darwin',
    'Requires a logged-in, unlocked Mac; confirm system permission dialogs locally',
  )
  const directory = mkdtempSync(
    join(tmpdir(), 'coder-mac-desktop-integration-'),
  )
  const previous = process.env.CODER_CONFIG_DIR

  process.env.CODER_CONFIG_DIR = directory

  context.after(() => {
    if (previous === undefined) {
      delete process.env.CODER_CONFIG_DIR
    } else {
      process.env.CODER_CONFIG_DIR = previous
    }

    assert.equal(dirname(resolve(directory)), resolve(tmpdir()))

    rmSync(directory, { recursive: true, force: true })
  })

  const screenshots = await Promise.all([
    runDesktopAction({ action: 'screenshot' }),
    runDesktopAction({ action: 'screenshot' }),
  ])

  assert.notEqual(screenshots[0].screenshotId, screenshots[1].screenshotId)

  for (const result of screenshots) {
    assert.equal(result.ok, true)

    assert.equal(result.platform, 'darwin')

    assert.equal(result.desktop.accessible, true)

    assert.equal(result.permissions.screenRecording, true)

    assert.ok(result.width > 0 && result.width <= 1600)

    assert.ok(result.height > 0)

    assert.equal(
      Buffer.from(result.image, 'base64').subarray(0, 2).toString('hex'),
      'ffd8',
    )

    assert.equal(
      readFileSync(
        join(
          directory,
          'computer-use-screenshots',
          result.screenshotId + '.jpg',
        ),
      ).toString('base64'),
      result.image,
    )
  }

  assert.deepEqual(readdirSync(directory).sort(), [
    'computer-use-screenshots',
    'computer-use.lock',
  ])
})
