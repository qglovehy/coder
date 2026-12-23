import assert from 'node:assert/strict'
import test from 'node:test'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import {
  packWindowsInstaller,
  validateInstallerConfiguration,
  windowsInstallerCompiler,
} from '../pack-windows-installer.mjs'
import { nativePayloadScript } from '../windows-x64-installer-template.mjs'
import { prepareNativeUninstall } from '../windows-native-uninstall.mjs'
import { distributablePath } from '../export-source.mjs'
import { packReleaseInstaller } from '../pack-release.mjs'
const execute = promisify(execFile)
const root = resolve(import.meta.dirname, '../..')

test('覆盖安装自动保留占用中的包内 Node，正常更新其他文件和未占用的 Node', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-locked-node-'))
  const payload = join(directory, 'payload')
  const workspace = join(directory, 'CodeR')
  const runtime = join(workspace, 'runtime/node/node.exe')
  const ready = join(directory, 'locked')
  const release = join(directory, 'release')
  const executable = join(directory, 'extract.exe')
  const source = join(directory, 'extract.nsi')
  let locker

  try {
    mkdirSync(join(payload, 'runtime/node'), { recursive: true })

    writeFileSync(join(payload, 'runtime/node/node.exe'), 'new runtime')

    writeFileSync(join(payload, 'runtime/node/npm.cmd'), 'new npm')

    writeFileSync(join(payload, 'app.txt'), 'new application')

    writeFileSync(
      source,
      `Unicode true\nName "CodeR extraction regression"\nOutFile "${executable}"\nRequestExecutionLevel user\nSilentInstall silent\nInstallDir "${workspace}"\nFunction ExtractCallback\nPop $0\nPop $1\nIntOp $9 $9 + 1\nFunctionEnd\nSection\nStrCpy $9 0\n${nativePayloadScript(payload)}\nIfErrors failed\nFileOpen $0 "$INSTDIR\\completed" w\nFileWrite $0 "$9"\nFileClose $0\nGoto done\nfailed:\nSetErrorLevel 1\ndone:\nSectionEnd\n`,
    )

    await execute(
      await windowsInstallerCompiler(root),
      ['/INPUTCHARSET', 'UTF8', source],
      { windowsHide: true },
    )

    await execute(executable, [], { windowsHide: true, timeout: 10000 })

    assert.equal(readFileSync(runtime, 'utf8'), 'new runtime')

    writeFileSync(runtime, 'old runtime')

    await execute(executable, [], { windowsHide: true, timeout: 10000 })

    assert.equal(readFileSync(runtime, 'utf8'), 'new runtime')

    writeFileSync(runtime, 'running runtime')

    writeFileSync(join(workspace, 'app.txt'), 'old application')

    writeFileSync(join(workspace, 'runtime/node/npm.cmd'), 'old npm')

    rmSync(join(workspace, 'completed'))
    const lockScript = join(directory, 'lock.ps1')

    writeFileSync(
      lockScript,
      `param($Path, $Ready, $Release)\n$ErrorActionPreference = 'Stop'\n$handle = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)\ntry { [IO.File]::WriteAllText($Ready, 'ready'); while (-not [IO.File]::Exists($Release)) { Start-Sleep -Milliseconds 50 } } finally { $handle.Dispose() }\n`,
    )

    locker = spawn(
      'powershell.exe',
      ['-NoProfile', '-File', lockScript, runtime, ready, release],
      { windowsHide: true, stdio: 'ignore' },
    )
    const deadline = Date.now() + 10000

    while (!existsSync(ready) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }

    assert.ok(existsSync(ready), 'fixture holds the Node executable open')

    assert.throws(() => writeFileSync(runtime, 'cannot replace'))

    await execute(executable, [], { windowsHide: true, timeout: 5000 })

    assert.equal(readFileSync(runtime, 'utf8'), 'running runtime')

    assert.equal(
      readFileSync(join(workspace, 'app.txt'), 'utf8'),
      'new application',
    )

    assert.equal(
      readFileSync(join(workspace, 'runtime/node/npm.cmd'), 'utf8'),
      'new npm',
    )

    assert.equal(readFileSync(join(workspace, 'completed'), 'utf8'), '3')

    const script = nativePayloadScript(payload)

    assert.equal(script.match(new RegExp('SetOverwrite try', 'g'))?.length, 1)

    assert.match(script, new RegExp('SetOverwrite on\\s+IfErrors'))

    const invalidWorkspace = join(directory, 'missing-runtime')

    mkdirSync(join(invalidWorkspace, 'runtime/node/node.exe'), {
      recursive: true,
    })

    await assert.rejects(
      execute(executable, ['/D=' + invalidWorkspace], {
        windowsHide: true,
        timeout: 5000,
      }),
      (error) => error.code === 1 && error.killed === false,
    )

    assert.equal(existsSync(join(invalidWorkspace, 'completed')), false)
  } finally {
    writeFileSync(release, 'release')

    if (locker && locker.exitCode === null && locker.signalCode === null) {
      await new Promise((resolve) => {
        locker.once('exit', resolve)
        const timer = setTimeout(() => locker.kill(), 2000)

        locker.once('exit', () => clearTimeout(timer))
      })
    }

    rmSync(directory, { recursive: true, force: true })
  }
})

const configuration = JSON.parse(
  readFileSync(join(root, 'nsis-diy-package/coder.json'), 'utf8'),
)

test('原生卸载交接使用现有服务的 origin/token，不依赖不存在的 url 字段', async () => {
  const directory = mkdtempSync(
    join(tmpdir(), 'coder-native-uninstall-contract-'),
  )
  const file = join(directory, 'session.json')

  try {
    await prepareNativeUninstall(
      file,
      directory,
      async (workspace, configuration, options) => {
        assert.equal(workspace, undefined)

        assert.equal(configuration, directory)

        assert.deepEqual(options, { openBrowser: false, elevateWindows: false })

        return { origin: 'http://127.0.0.1:12345', token: 'fixture-only-token' }
      },
    )

    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
      url: 'http://127.0.0.1:12345/#fixture-only-token',
    })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('Windows 混淆包复用 ZIP 的同一份目录额外生成 EXE，macOS 不调用 NSIS', async () => {
  const calls = []
  const pack = async (options) => {
    calls.push(options)

    return { file: 'CodeR-Setup.exe' }
  }

  assert.deepEqual(
    await packReleaseInstaller('release-directory', 'desktop', {
      platform: 'win32',
      codexVersion: '0.179.0',
      pack,
    }),
    { file: 'CodeR-Setup.exe' },
  )

  assert.deepEqual(calls, [
    {
      payload: 'release-directory',
      output: 'desktop',
      codexVersion: '0.179.0',
    },
  ])

  for (const platform of ['darwin', 'linux']) {
    assert.equal(
      await packReleaseInstaller('release-directory', 'desktop', {
        platform,
        pack,
      }),
      undefined,
    )
  }

  assert.equal(calls.length, 1)
})

test(
  'Windows 仅构建原生 x64 安装包，x86 请求在准备构建前即拒绝',
  { skip: process.platform !== 'win32' },
  async () => {
    await assert.rejects(
      packWindowsInstaller({ arch: 'x86' }),
      new RegExp('supports x64 only'),
    )
  },
)

test('CodeR AppID、版本及目录配置不能注入 NSIS 指令或越出工具目录', () => {
  assert.equal(validateInstallerConfiguration(configuration), configuration)

  for (const patch of [
    { appId: 'old\\product' },
    { directoryName: '../other' },
    { directoryName: '..' },
    { name: 'CodeR"\nExec bad' },
    { publisher: '$INSTDIR' },
    { version: '1.0' },
    { version: '65536.0.0.0' },
  ]) {
    assert.throws(() =>
      validateInstallerConfiguration({ ...configuration, ...patch }),
    )
  }

  assert.equal(distributablePath('nsis-diy-package/NSIS/makensis.exe'), false)

  assert.equal(distributablePath('scripts/windows-native-installer.ps1'), true)
})

test('安装进度 JSON 被短暂独占时继续等待，后台真正完成后才报告安装成功', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-progress-contention-'))
  const workspace = join(directory, 'CodeR')
  const nativeDirectory = join(directory, 'native-progress')
  const completion = join(nativeDirectory, 'completed.txt')
  const result = join(nativeDirectory, 'error.txt')

  try {
    mkdirSync(join(workspace, 'scripts'), { recursive: true })

    mkdirSync(nativeDirectory)

    writeFileSync(join(workspace, 'package.json'), '{"name":"coder-release"}')

    writeFileSync(join(workspace, 'Start-CodeR.vbs'), '')

    writeFileSync(join(workspace, 'scripts/delivery-files.json'), '[]')

    writeFileSync(
      join(workspace, 'scripts/first-start.ps1'),
      '\uFEFF' +
        String.raw`param([switch]$NoBrowser, [string]$ProgressFile)
$ErrorActionPreference = 'Stop'
$encoding = New-Object Text.UTF8Encoding($false)
$bytes = $encoding.GetBytes('{"step":5,"status":"running","detail":"fixture exclusive progress"}')
$stream = [IO.File]::Open($ProgressFile, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::None)
try {
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush()
    Start-Sleep -Milliseconds 1500
} finally { $stream.Dispose() }
foreach ($step in 0..29) {
    [IO.File]::WriteAllText($ProgressFile + '.next', '{"step":5,"status":"running","detail":"fixture atomic progress"}', $encoding)
    [IO.File]::Replace($ProgressFile + '.next', $ProgressFile, [Management.Automation.Language.NullString]::Value)
    Start-Sleep -Milliseconds 10
}
[IO.File]::WriteAllText($ProgressFile + '.next', '{"step":6,"status":"completed","detail":"fixture completed"}', $encoding)
[IO.File]::Replace($ProgressFile + '.next', $ProgressFile, [Management.Automation.Language.NullString]::Value)
`,
    )

    await execute(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(root, 'scripts/windows-native-installer.ps1'),
        '-Action',
        'Install',
        '-Workspace',
        workspace,
        '-ConfigDirectory',
        join(directory, 'private'),
        '-ProgressDirectory',
        nativeDirectory,
        '-CompletionFile',
        completion,
        '-ResultFile',
        result,
      ],
      { windowsHide: true, timeout: 15000 },
    )

    assert.equal(
      readFileSync(completion, 'utf16le').replace(new RegExp('^\\uFEFF'), ''),
      '0',
    )

    assert.equal(
      readFileSync(
        join(nativeDirectory, 'coder-progress-value.txt'),
        'utf16le',
      ).replace(new RegExp('^\\uFEFF'), ''),
      '99',
    )

    assert.equal(
      readFileSync(
        join(nativeDirectory, 'coder-progress-detail.txt'),
        'utf16le',
      ).replace(new RegExp('^\\uFEFF'), ''),
      'fixture completed',
    )

    assert.equal(existsSync(result), false)
  } finally {
    // A failing reader must not leave this isolated writer using its fixture directory.
    await new Promise((resolve) => setTimeout(resolve, 2000))

    rmSync(directory, { recursive: true, force: true })
  }
})

test('原生安装拒绝覆盖外部文件，并区分 Git 待安装、真正完成和失败', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-native-setup-test-'))
  const workspace = join(directory, '中文 空格', 'CodeR')
  const privateDirectory = join(directory, 'private space')
  const helper = join(root, 'scripts/windows-native-installer.ps1')
  const common = [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    helper,
    '-Workspace',
    workspace,
    '-ConfigDirectory',
    privateDirectory,
  ]

  mkdirSync(join(workspace, 'scripts'), { recursive: true })

  writeFileSync(join(workspace, 'other.txt'), 'keep')

  try {
    await assert.rejects(
      execute('powershell.exe', [...common, '-Action', 'Prepare']),
      (error) => {
        assert.equal(error.code, 1)

        return true
      },
    )

    assert.equal(readFileSync(join(workspace, 'other.txt'), 'utf8'), 'keep')

    writeFileSync(join(workspace, 'package.json'), '{"name":"coder-release"}')

    writeFileSync(join(workspace, 'Start-CodeR.vbs'), '')

    writeFileSync(join(workspace, 'scripts/delivery-files.json'), '[]')

    writeFileSync(
      join(workspace, 'scripts/first-start.ps1'),
      '\uFEFF' +
        String.raw`param([switch]$NoBrowser, [string]$ProgressFile)
if (-not $NoBrowser) { throw 'Browser must not open during native installation' }
# Match the real setup's atomic snapshots so polling cannot read a partial fixture write.
[IO.File]::WriteAllText(($ProgressFile + '.next'), (@{ step = 2; status = 'running'; detail = 'fixture dependencies' } | ConvertTo-Json), [Text.Encoding]::UTF8)
[IO.File]::Move(($ProgressFile + '.next'), $ProgressFile)
Start-Sleep -Milliseconds 400
[IO.File]::WriteAllText(($ProgressFile + '.next'), (@{ step = 6; status = $env:CODER_NATIVE_FIXTURE_STATUS; detail = 'fixture' } | ConvertTo-Json), [Text.Encoding]::UTF8)
[IO.File]::Replace(($ProgressFile + '.next'), $ProgressFile, [Management.Automation.Language.NullString]::Value)
if ($env:CODER_NATIVE_FIXTURE_EXIT) { exit 5 }
`,
    )

    for (const [status, code] of [
      ['completed', 0],
      ['failed', 1],
    ]) {
      let actual = 0

      try {
        await execute('powershell.exe', [...common, '-Action', 'Install'], {
          env: { ...process.env, CODER_NATIVE_FIXTURE_STATUS: status },
        })
      } catch (error) {
        actual = error.code
      }

      assert.equal(actual, code, status)

      const nativeDirectory = join(directory, 'progress-' + status)

      mkdirSync(nativeDirectory)

      let nativeCode = 0

      try {
        await execute(
          'powershell.exe',
          [
            ...common,
            '-Action',
            'Install',
            '-ProgressDirectory',
            nativeDirectory,
            '-CompletionFile',
            join(nativeDirectory, 'completed.txt'),
          ],
          {
            env: { ...process.env, CODER_NATIVE_FIXTURE_STATUS: status },
          },
        )
      } catch (error) {
        nativeCode = error.code
      }

      assert.equal(nativeCode, code, 'native progress: ' + status)

      assert.equal(
        readFileSync(join(nativeDirectory, 'completed.txt'), 'utf16le').replace(
          new RegExp('^\\uFEFF'),
          '',
        ),
        String(code),
      )

      assert.equal(
        readFileSync(
          join(nativeDirectory, 'coder-progress-value.txt'),
          'utf16le',
        ).replace(new RegExp('^\\uFEFF'), ''),
        '99',
      )

      assert.equal(
        readFileSync(
          join(nativeDirectory, 'coder-progress-detail.txt'),
          'utf16le',
        ).replace(new RegExp('^\\uFEFF'), ''),
        'fixture',
      )
    }

    const failedProcessDirectory = join(directory, 'failed-process')

    mkdirSync(failedProcessDirectory)

    await assert.rejects(
      execute(
        'powershell.exe',
        [
          ...common,
          '-Action',
          'Install',
          '-ProgressDirectory',
          failedProcessDirectory,
          '-CompletionFile',
          join(failedProcessDirectory, 'completed.txt'),
        ],
        {
          env: {
            ...process.env,
            CODER_NATIVE_FIXTURE_STATUS: 'completed',
            CODER_NATIVE_FIXTURE_EXIT: '1',
          },
        },
      ),
      (error) => error.code === 1,
    )

    assert.equal(existsSync(privateDirectory), false)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
