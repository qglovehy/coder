import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { projectRoot } from '../../config/local.mjs'

/** 复制真实 VBS 入口到隔离目录，运行时只允许执行测试自己的 PowerShell 脚本。
 * @param context 测试生命周期。
 * @param script 可选的测试 PowerShell 内容，不提供时重现缺少 scripts 的目录。
 */
function fixture(context, script) {
  const root = mkdtempSync(join(tmpdir(), 'coder-launcher-test-'))
  const workspace = join(root, 'My CodeR App')

  mkdirSync(workspace)

  copyFileSync(
    join(projectRoot, 'Start-CodeR.vbs'),
    join(workspace, 'Start-CodeR.vbs'),
  )

  if (script) {
    const path = join(workspace, 'scripts/show-installer.ps1')

    mkdirSync(dirname(path), { recursive: true })

    writeFileSync(path, '\uFEFF' + script)
  }

  context.after(() => {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

    rmSync(root, { recursive: true, force: true })
  })

  return workspace
}

/** 使用 Windows 控制台脚本宿主运行真实入口，批处理模式不会显示任何测试弹窗。
 * @param workspace 隔离的测试安装目录。
 * @param args 用户传入的固定启动参数。
 */
function launch(workspace, args = []) {
  return spawnSync(
    join(process.env.SystemRoot, 'System32/cscript.exe'),
    ['//B', '//NoLogo', join(workspace, 'Start-CodeR.vbs'), ...args],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    },
  )
}

test(
  '解压目录缺少 scripts 时入口直接报告缺失的绝对路径和完整解压提示',
  { skip: process.platform !== 'win32' },
  (context) => {
    const workspace = fixture(context)
    const result = launch(workspace)

    assert.equal(result.status, 1)

    assert.ok(
      result.stderr.includes(join(workspace, 'scripts/show-installer.ps1')),
    )

    assert.match(
      result.stderr,
      new RegExp('Fully extract[\\s\\S]*scripts folder'),
    )
  },
)

for (const autoStart of [false, true]) {
  test(
    '真实 VBS 保留空格路径和桌面启动参数：' + autoStart,
    { skip: process.platform !== 'win32' },
    (context) => {
      const workspace = fixture(
        context,
        "param([switch]$AutoStart)\n[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'started.txt'), $AutoStart.IsPresent.ToString())",
      )
      const result = launch(workspace, autoStart ? ['--open'] : [])

      assert.equal(result.status, 0, result.stderr)

      assert.equal(
        readFileSync(join(workspace, 'scripts/started.txt'), 'utf8'),
        autoStart ? 'True' : 'False',
      )
    },
  )
}

test(
  'PowerShell 已显示具体错误后，VBS 保留退出码且不重复弹出通用错误',
  { skip: process.platform !== 'win32' },
  (context) => {
    const workspace = fixture(context, 'exit 2')
    const result = launch(workspace)

    assert.equal(result.status, 2)

    assert.equal(result.stderr, '')
  },
)

test(
  'PowerShell 意外退出仍显示可定位日志的提示并保留失败状态',
  { skip: process.platform !== 'win32' },
  (context) => {
    const workspace = fixture(context, 'exit 1')
    const result = launch(workspace)

    assert.equal(result.status, 1)

    assert.match(result.stderr, new RegExp('launcher-error\\.log'))
  },
)
