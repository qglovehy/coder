import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { runWindowsAction, DesktopIndicatorSession } from '../computer-use.mjs'

/** 读取临时桌面任务，验证驱动调用后没有遗留任务。
 * @param script 固定的只读 PowerShell 程序。
 */
function inspectWindows(script) {
  return execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
  }).trim()
}

test('真实 Windows 桌面截图进入交互会话，成功及失败均清理临时任务', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-desktop-integration-'))
  const previous = process.env.CODER_CONFIG_DIR

  process.env.CODER_CONFIG_DIR = root

  context.after(() => {
    if (previous === undefined) {
      delete process.env.CODER_CONFIG_DIR
    } else {
      process.env.CODER_CONFIG_DIR = previous
    }

    assert.equal(dirname(resolve(root)), resolve(tmpdir()))

    rmSync(root, { recursive: true, force: true })
  })

  assert.equal(
    process.platform,
    'win32',
    'Requires an unlocked Windows desktop',
  )
  const queryTasks =
    "$s = New-Object -ComObject Schedule.Service; $s.Connect(); @($s.GetFolder('\\').GetTasks(1) | Where-Object Name -like 'CodeRComputer-*' | ForEach-Object Name) | Sort-Object | ConvertTo-Json -Compress"
  const before = inspectWindows(queryTasks)
  const result = await runWindowsAction({ action: 'screenshot' })

  assert.equal(result.ok, true)

  assert.match(result.screenshotId, new RegExp('^[a-f0-9-]{36}$'))

  assert.equal(
    readFileSync(
      join(root, 'computer-use-screenshots', result.screenshotId + '.jpg'),
    ).toString('base64'),
    result.image,
  )

  assert.ok(result.sessionId > 0, 'Screenshot must run outside Session 0')

  assert.ok(result.width > 0 && result.width <= 1600)

  assert.ok(result.height > 0)

  assert.equal(
    Buffer.from(result.image, 'base64').subarray(0, 2).toString('hex'),
    'ffd8',
  )

  assert.equal(inspectWindows(queryTasks), before)

  // Invoke the native worker directly to exercise its failure cleanup, without input.
  const driver = fileURLToPath(
    new URL('../computer-use-windows.ps1', import.meta.url),
  )
  const failure = JSON.parse(
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        driver,
      ],
      { input: '{"action":"invalid"}\n', encoding: 'utf8', windowsHide: true },
    ),
  )

  assert.equal(failure.ok, false)

  assert.match(failure.error, new RegExp('Unknown desktop action'))

  assert.equal(inspectWindows(queryTasks), before)

  // A failed worker must not break the next request or leave the mutex held.
  assert.equal((await runWindowsAction({ action: 'screenshot' })).ok, true)

  assert.equal(inspectWindows(queryTasks), before)

  // The same native UI must survive screenshot responses and the gap between actions.
  const indicator = new DesktopIndicatorSession()

  try {
    const first = await indicator.run({ action: 'screenshot' })
    const pid = indicator.child.pid
    const id = first.indicatorId

    assert.ok(existsSync(indicator.lease + '.ready'))

    await new Promise((done) => setTimeout(done, 500))
    const second = await indicator.run({ action: 'screenshot' })

    assert.equal(second.indicatorId, id)

    assert.equal(indicator.child.pid, pid)

    assert.equal(indicator.child.exitCode, null)

    assert.ok(existsSync(indicator.lease + '.ready'))
  } finally {
    indicator.close()

    await indicator.exited
  }

  assert.equal(existsSync(indicator.lease + '.ready'), false)

  assert.equal(inspectWindows(queryTasks), before)
})
