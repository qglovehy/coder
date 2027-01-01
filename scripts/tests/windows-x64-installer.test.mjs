import assert from 'node:assert/strict'
import test from 'node:test'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { randomBytes } from 'node:crypto'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
  openSync,
  closeSync,
  copyFileSync,
  utimesSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import {
  nativePayloadScript,
  prepareX64InstallerTemplate,
} from '../windows-x64-installer-template.mjs'
import {
  windowsExecutableMachine,
  windowsInstallerCompiler,
} from '../pack-windows-installer.mjs'

const execute = promisify(execFile)
const root = resolve(import.meta.dirname, '../..')
const environment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => name.toUpperCase() !== 'PSMODULEPATH',
  ),
)

/** Create isolated installer artifacts and remove only their owned paths.
 * @param context Test cleanup lifecycle.
 */
function fixture(context) {
  const staging = mkdtempSync(join(tmpdir(), 'coder-x64-installer-test-'))
  const id = 'CodeRX64Test' + randomBytes(6).toString('hex')
  const configuration = {
    name: id,
    appId: id,
    publisher: id,
    directoryName: id,
    version: '1.0.0.0',
  }

  context.after(async () => {
    if (process.platform === 'win32') {
      await execute(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Remove-Item -LiteralPath 'HKCU:\\Software\\${id}', 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${id}', ([IO.Path]::Combine([Environment]::GetFolderPath('Desktop'), '${id}.lnk')), ([IO.Path]::Combine([Environment]::GetFolderPath('Programs'), '${id}')) -Recurse -Force -ErrorAction SilentlyContinue; exit 0`,
        ],
        { env: environment, windowsHide: true },
      )
    }

    assert.ok(resolve(staging).startsWith(resolve(tmpdir()) + sep))

    rmSync(staging, { recursive: true, force: true, maxRetries: 10 })
  })

  return { staging, configuration }
}

/** Compile a real native installer with a harmless service fixture.
 * @param context Test lifecycle.
 * @param options Selects the installer scenario, worker, and compiler source.
 */
async function compileFixture(context, options = {}) {
  const {
    fail = false,
    nativeWorker = false,
    simulateStartupFailure = false,
    interactiveUninstall = false,
    useBundledCompiler = false,
  } = options
  const { staging, configuration } = fixture(context)
  const payload = join(staging, 'payload')
  const workspace = join(staging, 'installed with spaces')

  mkdirSync(join(staging, 'tools'))

  mkdirSync(join(staging, 'Output'))

  mkdirSync(payload)

  writeFileSync(join(payload, 'Start-CodeR.vbs'), "' isolated fixture")

  if (nativeWorker) {
    mkdirSync(join(payload, 'scripts'))

    mkdirSync(join(payload, 'runtime/fixture'), { recursive: true })

    writeFileSync(join(payload, 'package.json'), '{"name":"coder-release"}')

    writeFileSync(join(payload, 'scripts/delivery-files.json'), '[]')

    writeFileSync(
      join(payload, 'runtime/fixture/program.txt'),
      'new program fixture',
    )

    writeFileSync(
      join(payload, 'scripts/first-start.ps1'),
      `param([switch]$NoBrowser, [string]$ProgressFile)
$ErrorActionPreference = 'Stop'
if (-not $NoBrowser) { throw 'The installer must not open the browser.' }
$installed = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../runtime/fixture/program.txt') -Raw
if ($installed -ne 'new program fixture') { throw 'The old program file was not replaced.' }
[IO.File]::WriteAllText($ProgressFile, '{"step":6,"status":"completed","detail":"fixture complete"}')
`,
    )
  }

  if (fail) {
    writeFileSync(join(payload, 'fail-install'), 'fixture')
  }

  writeFileSync(
    join(staging, 'tools/windows-native-installer.ps1'),
    `param([string]$Action, [string]$Workspace, [string]$KeepConfig, [string]$ResultFile)
$ErrorActionPreference = 'Stop'
Add-Content -LiteralPath ($Workspace + '.actions') -Value ($Action + ':' + $KeepConfig)
if ($Action -eq 'Install' -and (Test-Path -LiteralPath (Join-Path $Workspace 'fail-install'))) {
    [IO.File]::WriteAllText($ResultFile, 'fixture ETIMEDOUT downloading dependencies', [Text.Encoding]::Unicode)
    exit 7
}
if ($Action -eq 'Uninstall') {
    [IO.File]::WriteAllText(($Workspace + '.uninstalled'), $KeepConfig)
}
exit 0
`,
  )

  if (nativeWorker) {
    const worker = join(staging, 'tools/windows-native-installer.ps1')
    copyFileSync(join(root, 'scripts/windows-native-installer.ps1'), worker)
    if (simulateStartupFailure) {
      const content = readFileSync(worker, 'utf8')
      const relay = 'if ($UnicodeLog) {'
      assert.ok(content.includes(relay))
      const withRelayFailure = content.replace(
        relay,
        () => `
if ($UnicodeLog -and $Action -eq 'Install' -and $env:CODER_TEST_INSTALLER_STARTUP_FAILURE -eq 'relay') {
    exit -1073741801
}
${relay}`,
      )
      const started =
        "    if ($StartedFile) { [IO.File]::WriteAllText($StartedFile, 'worker') }"
      assert.ok(content.includes(started))
      writeFileSync(
        worker,
        withRelayFailure.replace(
          started,
          () => `
    if ($Action -eq 'Prepare') {
        $parentId = (Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $PID").ParentProcessId
        if ($parentId -ne $InstallerPid) { throw 'Prepare must be launched directly by the wizard.' }
    }
    if ($Action -eq 'Install' -and $StartedFile -and $env:CODER_TEST_INSTALLER_STARTUP_FAILURE -eq 'before') {
        exit -1073741801
    }
${started}
    Add-Content -LiteralPath ($Workspace + '.actions') -Value $Action
    if ($Action -eq 'Install' -and $StartedFile -and $env:CODER_TEST_INSTALLER_STARTUP_FAILURE -eq 'after') {
        exit -1073741801
    }`,
        ),
      )
    }
  }

  const { project } = prepareX64InstallerTemplate(staging, configuration, root)
  const source = join(project, 'soft_setup.nsi')

  if (interactiveUninstall) {
    const script = readFileSync(source, 'utf8')
      .replace('!insertmacro MUI_UNPAGE_CONFIRM', '')
      .replace('!insertmacro MUI_UNPAGE_FINISH', '')
      .replace(
        'Section "Uninstall"',
        'Section "Uninstall"\n    SetAutoClose true',
      )
      .replace(
        '    nsDialogs::Show',
        '    ${NSD_CreateTimer} un.SubmitOptions 100\n    nsDialogs::Show',
      )

    writeFileSync(
      source,
      script +
        `
Function un.SubmitOptions
    \${NSD_KillTimer} un.SubmitOptions
    \${If} \${FileExists} "$INSTDIR\\delete-config.fixture"
        \${NSD_Uncheck} $KeepCheckbox
    \${EndIf}
    SendMessage $HWNDPARENT \${WM_COMMAND} 1 0
FunctionEnd
`,
    )
  }

  writeFileSync(join(payload, 'install-only.fixture'), 'manual installation')

  writeFileSync(
    join(staging, 'SetupScripts/app.nsh'),
    nativePayloadScript(payload, {
      allowExistingNode: false,
    }),
  )

  await execute(
    await windowsInstallerCompiler(useBundledCompiler ? staging : root),
    [
      '/V2',
      '/INPUTCHARSET',
      'UTF8',
      '/DINSTALL_OUTPUT_NAME=fixture.exe',
      source,
    ],
    { windowsHide: true },
  )

  return {
    staging,
    workspace,
    configuration,
    installer: join(staging, 'Output/fixture.exe'),
  }
}

test('PE 架构检测拒绝损坏及非 PE 文件', (context) => {
  const { staging } = fixture(context)
  const file = join(staging, 'invalid.exe')

  writeFileSync(file, 'not a PE')

  assert.throws(
    () => windowsExecutableMachine(file),
    new RegExp('Invalid Windows executable'),
  )
  const bytes = Buffer.alloc(64)

  bytes.write('MZ')

  bytes.writeUInt32LE(0xffffffff, 60)

  writeFileSync(file, bytes)

  assert.throws(
    () => windowsExecutableMachine(file),
    new RegExp('Invalid PE header'),
  )
})

test('后台服务持续运行时安装正常结束，失败退出仍保留中文日志', async (context) => {
  const { staging } = fixture(context)
  const workspace = join(staging, 'CodeR')
  const scripts = join(workspace, 'scripts')
  const childRecord = join(staging, 'child.pid')
  const helper = join(root, 'scripts/windows-native-installer.ps1')
  const result = join(staging, 'error.txt')

  mkdirSync(scripts, { recursive: true })

  writeFileSync(join(workspace, 'package.json'), '{"name":"coder-release"}')

  writeFileSync(join(workspace, 'Start-CodeR.vbs'), '')

  writeFileSync(join(scripts, 'delivery-files.json'), '[]')

  writeFileSync(join(scripts, 'background.mjs'), 'setTimeout(() => {}, 60000)')

  writeFileSync(
    join(scripts, 'first-start.ps1'),
    '\uFEFF' +
      `param([switch]$NoBrowser, [string]$ProgressFile)
$child = Start-Process -FilePath '${process.execPath.replaceAll("'", "''")}' -ArgumentList ('"' + (Join-Path $PSScriptRoot 'background.mjs') + '"') -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $PSScriptRoot 'background.out') -RedirectStandardError (Join-Path $PSScriptRoot 'background.err')
[IO.File]::WriteAllText('${childRecord.replaceAll("'", "''")}', [string]$child.Id)
Write-Host '安装收尾中文日志'
$status = if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'fail')) { 'failed' } else { 'completed' }
[IO.File]::WriteAllText($ProgressFile, (@{ step = 6; status = $status; detail = '安装收尾失败' } | ConvertTo-Json), [Text.Encoding]::UTF8)
Start-Sleep -Milliseconds 500
[Console]::Write('退出前的无换行日志')
`,
  )

  for (const fail of [false, true]) {
    if (fail) {
      writeFileSync(join(scripts, 'fail'), '')
    }

    try {
      const output = join(staging, 'worker.log')
      const logFile = openSync(output, 'w')
      const child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          helper,
          '-UnicodeLog',
          '-Action',
          'Install',
          '-Workspace',
          workspace,
          '-ResultFile',
          result,
        ],
        {
          env: environment,
          windowsHide: true,
          stdio: ['ignore', logFile, logFile],
        },
      )

      closeSync(logFile)

      const timer = setTimeout(() => child.kill(), 8000)
      let outcome

      try {
        outcome = await new Promise((resolve, reject) => {
          child.once('error', reject)

          child.once('exit', (code, signal) => resolve({ code, signal }))
        })
      } finally {
        clearTimeout(timer)
      }

      assert.equal(child.killed, false, '不应等待后台服务退出或触发安装超时')

      assert.equal(outcome.code, fail ? 1 : 0)

      assert.equal(outcome.signal, null)

      assert.match(
        readFileSync(output, 'utf16le'),
        new RegExp('安装收尾中文日志'),
      )

      assert.match(
        readFileSync(output, 'utf16le'),
        new RegExp('退出前的无换行日志'),
      )

      assert.doesNotThrow(() => {
        process.kill(Number(readFileSync(childRecord, 'utf8')), 0)
      }, '安装结束不能停止已启动的后台服务')

      if (fail) {
        assert.match(
          readFileSync(result, 'utf16le'),
          new RegExp('安装收尾失败'),
        )
      }
    } finally {
      if (existsSync(childRecord)) {
        process.kill(Number(readFileSync(childRecord, 'utf8')))
      }
    }
  }
})

test('真实日志插件完整显示中文、原生程序输出及失败原因', async (context) => {
  const { staging } = fixture(context)
  const workspace = join(staging, '中文 安装目录')
  const scripts = join(workspace, 'scripts')
  const output = join(staging, 'log.txt')
  const source = join(staging, 'log.nsi')
  const executable = join(staging, 'log.exe')
  const worker = join(root, 'scripts/windows-native-installer.ps1')
  const message = '首次准备项目依赖，可能需要几分钟…'
  const failure = '下载失败，请检查网络后重试。'
  const installerSource = readFileSync(
    join(root, 'scripts/windows-x64-installer.nsi'),
    'utf8',
  )
  const command = /StrCpy \$WorkerCommand (.+)/
    .exec(installerSource)[1]
    .replaceAll('${Action}', 'Install')
    .replaceAll('${WorkerArguments}', '')
  const logArguments = /nsExec::ExecToLog '(.+)'/.exec(installerSource)[1]

  mkdirSync(scripts, { recursive: true })

  writeFileSync(join(workspace, 'package.json'), '{"name":"coder-release"}')

  writeFileSync(join(workspace, 'Start-CodeR.vbs'), '')

  writeFileSync(join(scripts, 'delivery-files.json'), '[]')

  writeFileSync(
    join(scripts, 'log.mjs'),
    'console.error("npm warn deprecated 中文警告"); console.log("中文标准输出")',
  )

  writeFileSync(
    join(scripts, 'first-start.ps1'),
    '\uFEFF' +
      `param([switch]$NoBrowser, [string]$ProgressFile)
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
Write-Host '${message}'
& '${process.execPath.replaceAll("'", "''")}' (Join-Path $PSScriptRoot 'log.mjs') | Out-Host
$status = if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'fail')) { 'failed' } else { 'completed' }
[IO.File]::WriteAllText($ProgressFile, (@{ step = 6; status = $status; detail = '${failure}' } | ConvertTo-Json), [Text.Encoding]::UTF8)
`,
  )

  writeFileSync(
    source,
    `Unicode true
Target amd64-unicode
Name "CodeR Unicode log regression"
OutFile "${executable}"
RequestExecutionLevel user
SilentInstall silent
Var KeepConfiguration
Var WorkerCommand
Section
InitPluginsDir
File /oname=$PLUGINSDIR\\coder-native.ps1 "${worker}"
StrCpy $INSTDIR "${workspace}"
StrCpy $KeepConfiguration "1"
StrCpy $WorkerCommand ${command}
nsExec::ExecToStack '${logArguments}'
Pop $0
Pop $1
FileOpen $2 "${output}" w
FileWriteUTF16LE $2 "$0$\\r$\\n$1"
FileClose $2
SectionEnd
`,
  )

  await execute(
    await windowsInstallerCompiler(root),
    ['/V2', '/INPUTCHARSET', 'UTF8', source],
    { windowsHide: true },
  )

  for (const fail of [false, true]) {
    if (fail) {
      writeFileSync(join(scripts, 'fail'), '')
    }

    await execute(executable, [], { windowsHide: true, timeout: 15000 })

    const log = readFileSync(output, 'utf16le')

    assert.ok(log.startsWith((fail ? '1' : '0') + '\r\n'), log)

    assert.ok(log.includes(message), log)

    assert.ok(log.includes('npm warn deprecated 中文警告'), log)

    assert.ok(log.includes('中文标准输出'), log)

    if (fail) {
      assert.ok(log.includes(failure), log)
    }
  }
})

test(
  '没有本机 NSIS 时，内置工具生成真正 x64 的安装器与卸载器，保留配置卸载完成',
  {
    skip: process.platform !== 'win32',
  },
  async (context) => {
    const nsisHome = process.env.CODER_NSIS_HOME

    delete process.env.CODER_NSIS_HOME

    context.after(() => {
      if (nsisHome !== undefined) {
        process.env.CODER_NSIS_HOME = nsisHome
      }
    })
    const { installer, workspace, configuration } = await compileFixture(
      context,
      { useBundledCompiler: true },
    )

    assert.equal(windowsExecutableMachine(installer), 0x8664)

    await execute(installer, ['/S', '/D=' + workspace], {
      windowsHide: true,
      windowsVerbatimArguments: true,
      timeout: 30000,
    })

    assert.ok(existsSync(join(workspace, 'Start-CodeR.vbs')))

    assert.ok(existsSync(join(workspace, 'install-only.fixture')))

    assert.equal(
      windowsExecutableMachine(join(workspace, 'Uninstall-CodeR.exe')),
      0x8664,
    )

    assert.match(
      readFileSync(workspace + '.actions', 'utf8'),
      new RegExp('Prepare:1\\s+Install:1'),
    )
    const registration = await execute(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `(Get-ItemProperty -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${configuration.appId}').UninstallString`,
      ],
      { env: environment, windowsHide: true },
    )

    assert.equal(
      registration.stdout.trim(),
      '"' + join(workspace, 'Uninstall-CodeR.exe') + '"',
    )

    await execute(installer, ['/S'], {
      windowsHide: true,
      timeout: 30000,
    })

    assert.equal(
      readFileSync(workspace + '.actions', 'utf8').match(
        new RegExp('Install:1', 'g'),
      ).length,
      2,
      '覆盖安装应复用已有登记目录',
    )

    await execute(
      join(workspace, 'Uninstall-CodeR.exe'),
      ['/S', '_?=' + workspace],
      { windowsHide: true, windowsVerbatimArguments: true, timeout: 30000 },
    )

    assert.equal(readFileSync(workspace + '.uninstalled', 'utf8'), '1')
  },
)

test(
  '原生卸载将勾选和取消勾选正确传给清理程序',
  { skip: process.platform !== 'win32' },
  async (context) => {
    const { installer, workspace } = await compileFixture(context, {
      interactiveUninstall: true,
    })
    const execution = {
      windowsHide: true,
      windowsVerbatimArguments: true,
      timeout: 30000,
    }

    await execute(installer, ['/S', '/D=' + workspace], execution)

    for (const keep of ['1', '0']) {
      if (keep === '0') {
        writeFileSync(join(workspace, 'delete-config.fixture'), '')
      }

      await execute(
        join(workspace, 'Uninstall-CodeR.exe'),
        ['_?=' + workspace],
        execution,
      )

      assert.equal(readFileSync(workspace + '.uninstalled', 'utf8'), keep)
    }
  },
)

test('准备进程直接启动，日志进程启动失败只在安装开始前重试', async (context) => {
  const { installer, staging, workspace } = await compileFixture(context, {
    nativeWorker: true,
    simulateStartupFailure: true,
  })
  const install = (stage) =>
    execute(installer, ['/S', '/D=' + workspace], {
      env: {
        ...environment,
        CODER_CONFIG_DIR: join(staging, 'private'),
        CODER_TEST_INSTALLER_STARTUP_FAILURE: stage,
      },
      windowsHide: true,
      windowsVerbatimArguments: true,
      timeout: 30000,
    })

  await assert.rejects(install('after'), (error) => error.code === 1)
  assert.equal(existsSync(join(workspace, 'Uninstall-CodeR.exe')), false)
  const actions = () =>
    readFileSync(workspace + '.actions', 'utf8')
      .trim()
      .split(/\r?\n/)
  assert.deepEqual(actions(), ['Prepare', 'Install'])

  for (const stage of ['before', 'relay']) {
    await install(stage)
  }
  assert.deepEqual(actions(), [
    'Prepare',
    'Install',
    'Prepare',
    'Install',
    'Prepare',
    'Install',
  ])
  assert.ok(existsSync(join(workspace, 'Uninstall-CodeR.exe')))
})

test(
  '下载失败不显示成功、不登记新安装，也不生成卸载器',
  {
    skip: process.platform !== 'win32',
  },
  async (context) => {
    const { installer, workspace, configuration } = await compileFixture(
      context,
      { fail: true },
    )

    await assert.rejects(
      execute(installer, ['/S', '/D=' + workspace], {
        windowsHide: true,
        windowsVerbatimArguments: true,
        timeout: 30000,
      }),
      (error) => error.code === 1,
    )

    assert.equal(existsSync(join(workspace, 'Uninstall-CodeR.exe')), false)
    const registration = await execute(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Test-Path -LiteralPath 'HKCU:\\Software\\${configuration.appId}'`,
      ],
      { env: environment, windowsHide: true },
    )

    assert.equal(registration.stdout.trim(), 'False')
  },
)

test('真实 EXE 接管已中断的安装，保留配置并完整安装', async (context) => {
  const { installer, staging, workspace } = await compileFixture(context, {
    nativeWorker: true,
  })
  const directory = join(staging, 'private')
  const configuration = join(directory, 'configuration.json')
  const lock = join(workspace, '.coder-install.lock')
  const health = join(workspace, '.coder-install-health.json')
  const install = () =>
    execute(installer, ['/S', '/D=' + workspace], {
      env: { ...environment, CODER_CONFIG_DIR: directory },
      windowsHide: true,
      windowsVerbatimArguments: true,
      timeout: 30000,
    })

  await install()

  mkdirSync(directory)

  writeFileSync(configuration, 'preserve this data')

  writeFileSync(
    join(workspace, 'runtime/fixture/program.txt'),
    'partially updated',
  )
  const interruption = JSON.stringify({
    pid: process.pid,
    nativeInstaller: true,
  })

  writeFileSync(lock, interruption)

  writeFileSync(health, interruption)

  await assert.rejects(install(), (error) => error.code === 1)

  // A reused PID was started after these records, so it must not block or be stopped.
  const beforeOwnerStarted = new Date('2020-01-01T00:00:00Z')

  utimesSync(lock, beforeOwnerStarted, beforeOwnerStarted)

  utimesSync(health, beforeOwnerStarted, beforeOwnerStarted)

  await install()

  assert.equal(existsSync(lock), false)

  assert.equal(existsSync(health), false)

  assert.equal(readFileSync(configuration, 'utf8'), 'preserve this data')
})
