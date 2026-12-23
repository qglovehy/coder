import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  copyFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { readWebPort, saveWebPort, webPortAvailable } from '../web-port.mjs'
import { ensureReleaseWeb } from '../start-release-web.mjs'
import { createServer } from 'node:net'
import { once } from 'node:events'

/** 创建隔离的端口记录和启动脚本目录，不操作实际安装或浏览器。
 * @param context 测试生命周期。
 */
function fixture(context) {
  const root = mkdtempSync(join(tmpdir(), 'coder-web-port-test-'))
  const workspace = join(root, 'workspace')
  const directory = join(root, 'private')

  mkdirSync(join(workspace, 'scripts'), { recursive: true })

  context.after(() => {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

    rmSync(root, { recursive: true, force: true })
  })

  return { root, workspace, directory }
}

test('端口记录按安装目录隔离，忽略损坏及越界记录，拒绝保存无效端口', (context) => {
  const { workspace, directory } = fixture(context)

  assert.equal(readWebPort(workspace, directory), 9006)

  saveWebPort(9008, workspace, directory)

  assert.equal(readWebPort(workspace, directory), 9008)

  assert.equal(readWebPort(workspace + '-other', directory), 9006)
  const logs = join(directory, 'logs')
  const file = join(logs, readdirSync(logs)[0])

  for (const content of [
    '{',
    'null',
    '{}',
    JSON.stringify({ workspace: resolve(workspace), port: 65536 }),
    JSON.stringify({ workspace: resolve(workspace), port: '9008' }),
    JSON.stringify({ workspace: workspace + '-other', port: 9008 }),
  ]) {
    writeFileSync(file, content)

    assert.equal(readWebPort(workspace, directory), 9006)
  }

  for (const port of [0, 9005, 65536, NaN, '9008']) {
    assert.throws(
      () => saveWebPort(port, workspace, directory),
      new RegExp('端口无效'),
    )
  }
})

test(
  'Windows 正式启动入口打开实际端口并保留首次连接参数，后台启动与停止不打开浏览器',
  { skip: process.platform !== 'win32' },
  (context) => {
    const { root, workspace } = fixture(context)
    const scripts = join(workspace, 'scripts')
    const output = join(root, 'opened.txt')
    const wrapper = join(root, 'wrapper.ps1')

    copyFileSync(
      new URL('../start-mobile-chrome.ps1', import.meta.url),
      join(scripts, 'start-mobile-chrome.ps1'),
    )

    writeFileSync(join(workspace, 'release.json'), '{}')

    writeFileSync(
      join(scripts, 'start-release-web.mjs'),
      'process.stdout.write(JSON.stringify({port:9008,url:"http://127.0.0.1:9008/"}))',
    )

    writeFileSync(
      wrapper,
      `param([string]$NodePath, [string]$Entry, [string]$Output, [string]$Mode)
$ErrorActionPreference = 'Stop'
# Record the requested browser URL without starting any external application.
# FilePath is the address selected by the actual launcher.
function Start-Process {
    param([string]$FilePath)
    [IO.File]::WriteAllText($Output, $FilePath)
}
if ($Mode -eq 'stop') {
    & $Entry -NodePath $NodePath -Stop
} elseif ($Mode -eq 'background') {
    & $Entry -NodePath $NodePath -NoBrowser
} else {
    & $Entry -NodePath $NodePath -StartupUrl 'http://127.0.0.1:9006/#/pages/workspace/index?localSetup=fixture-only'
}
`,
    )

    for (const mode of ['open', 'background', 'stop']) {
      rmSync(output, { force: true })
      const result = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          wrapper,
          '-NodePath',
          process.execPath,
          '-Entry',
          join(scripts, 'start-mobile-chrome.ps1'),
          '-Output',
          output,
          '-Mode',
          mode,
        ],
        {
          encoding: 'utf8',
          windowsHide: true,
          env: Object.fromEntries(
            Object.entries(process.env).filter(
              ([name]) => name.toUpperCase() !== 'PSMODULEPATH',
            ),
          ),
        },
      )

      assert.equal(result.status, 0, result.stderr || result.error?.message)

      if (mode === 'open') {
        assert.equal(
          readFileSync(output, 'utf8'),
          'http://127.0.0.1:9008/#/pages/workspace/index?localSetup=fixture-only',
        )
      } else {
        assert.equal(existsSync(output), false)
      }
    }
  },
)

test('端口探测识别非 HTTP 占用，检查结束后释放监听', async (context) => {
  const server = createServer()

  context.after(() => server.close())

  server.listen(0, '0.0.0.0')

  await once(server, 'listening')
  const port = server.address().port

  assert.equal(await webPortAvailable(port), false)

  await new Promise((ready) => server.close(ready))

  assert.equal(await webPortAvailable(port), true)

  assert.equal(await webPortAvailable(port), true)
})

test('启动前拒绝非法端口，不创建密钥或遗留后台服务', async (context) => {
  const { workspace, directory } = fixture(context)

  for (const port of [0, 9005, 65536, 9006.5, NaN, '9006']) {
    await assert.rejects(
      ensureReleaseWeb({ workspace, directory, port }),
      new RegExp('网页端口无效'),
    )
  }

  assert.equal(existsSync(join(directory, 'logs')), false)
})
