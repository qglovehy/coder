import assert from 'node:assert/strict'
import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'

const execute = promisify(execFile)
const root = resolve(import.meta.dirname, '../..')
const environment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => name.toUpperCase() !== 'PSMODULEPATH',
  ),
)

/** Quote a fixture path as a literal PowerShell argument.
 * @param value Path or text that must not be interpreted as shell code.
 */
function psLiteral(value) {
  return "'" + value.replaceAll("'", "''") + "'"
}

/** Remove only the isolated directory allocated by this regression suite.
 * @param directory Verified temporary fixture directory.
 */
function removeFixture(directory) {
  assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))

  rmSync(directory, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  })
}

for (const kind of ['setup', 'native']) {
  test(
    kind + ' 进度写入等待短暂读取占用，持续占用则保留原文件并明确失败',
    async () => {
      const directory = mkdtempSync(join(tmpdir(), 'coder-progress-reader-'))
      const destination = join(directory, 'progress.txt')
      const locker = join(directory, 'reader.ps1')
      const script = join(directory, 'check.ps1')
      const ready = join(directory, 'ready')
      const load =
        kind === 'native'
          ? `. ${psLiteral(join(root, 'scripts/windows-native-installer.ps1'))} -Workspace ${psLiteral(join(directory, 'CodeR'))} -ConfigDirectory ${psLiteral(join(directory, 'private'))} -FunctionsOnly`
          : String.raw`$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile(${psLiteral(join(root, 'scripts/first-start.ps1'))}, [ref]$tokens, [ref]$errors)
$definition = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Write-SetupProgress' }, $true)
. ([scriptblock]::Create($definition.Extent.Text))
$ProgressFile = ${psLiteral(destination)}
$setupDirectory = ${psLiteral(directory)}`
      const publish =
        kind === 'native'
          ? `Write-NativeInstallerFile ${psLiteral(destination)} '中文进度'`
          : "Write-SetupProgress 3 '中文进度'"
      const read =
        kind === 'native'
          ? `[IO.File]::ReadAllText(${psLiteral(destination)}, [Text.Encoding]::Unicode)`
          : `([IO.File]::ReadAllText(${psLiteral(destination)}) | ConvertFrom-Json).detail`

      try {
        writeFileSync(
          locker,
          String.raw`param([string]$Path, [string]$Ready)
$ErrorActionPreference = 'Stop'
$handle = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
try {
    [IO.File]::WriteAllText($Ready, 'ready')
    Start-Sleep -Milliseconds 1200
} finally { $handle.Dispose() }
`,
        )

        writeFileSync(
          script,
          '\uFEFF' +
            String.raw`$ErrorActionPreference = 'Stop'
${load}
[IO.File]::WriteAllText(${psLiteral(destination)}, 'original')
$reader = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @('-NoProfile', '-File', ${psLiteral(locker)}, ${psLiteral(destination)}, ${psLiteral(ready)}) -WindowStyle Hidden -PassThru
try {
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    while (-not [IO.File]::Exists(${psLiteral(ready)})) {
        if ($reader.HasExited -or [DateTime]::UtcNow -gt $deadline) { throw 'Reader did not acquire its fixture lock.' }
        Start-Sleep -Milliseconds 20
    }
    ${publish}
    if ((${read}) -ne '中文进度') { throw 'Transient reader contention lost the progress update.' }
} finally {
    $reader.WaitForExit()
    $reader.Dispose()
}
$previous = [IO.File]::ReadAllBytes(${psLiteral(destination)})
$held = [IO.File]::Open(${psLiteral(destination)}, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
$rejected = $false
try {
    try { ${publish} } catch {
        $rejected = ($_.Exception.GetBaseException().HResult -band 0xffff) -in @(32, 33)
    }
} finally { $held.Dispose() }
if (-not $rejected) { throw 'Persistent contention must remain an explicit error.' }
if ([Convert]::ToBase64String($previous) -ne [Convert]::ToBase64String([IO.File]::ReadAllBytes(${psLiteral(destination)}))) { throw 'Failed publication replaced the last readable state.' }
if (Test-Path -LiteralPath (${psLiteral(destination)} + '.next')) { throw 'Failed publication left its temporary file behind.' }
`,
        )

        await execute('powershell.exe', ['-NoProfile', '-File', script], {
          windowsHide: true,
          env: environment,
          timeout: 25000,
        })
      } finally {
        removeFixture(directory)
      }
    },
  )
}

test('原生进度交接失败后等待后台安装释放互斥锁，再通知界面允许重试', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-retry-process-'))
  const workspace = join(directory, 'CodeR')
  const progress = join(directory, 'native-progress')
  const marker = join(workspace, 'worker-finished')
  const completion = join(progress, 'completed.txt')
  const mutex = 'Local\\CodeRFixture-' + directory.split(sep).at(-1)

  try {
    mkdirSync(join(workspace, 'scripts'), { recursive: true })

    // A permanent handoff error must not leave the setup worker running unobserved.
    mkdirSync(join(progress, 'coder-progress-detail.txt'), { recursive: true })

    writeFileSync(join(workspace, 'package.json'), '{"name":"coder-release"}')

    writeFileSync(join(workspace, 'Start-CodeR.vbs'), '')

    writeFileSync(join(workspace, 'scripts/delivery-files.json'), '[]')

    writeFileSync(
      join(workspace, 'scripts/first-start.ps1'),
      '\uFEFF' +
        String.raw`param([switch]$NoBrowser, [string]$ProgressFile)
$ErrorActionPreference = 'Stop'
$lock = New-Object Threading.Mutex($false, ${psLiteral(mutex)})
try {
    if (-not $lock.WaitOne(0)) { throw 'Fixture worker still holds the installation lock.' }
    [IO.File]::WriteAllText($ProgressFile, '{"step":3,"status":"running","detail":"fixture CLI installation"}')
    Start-Sleep -Milliseconds 2200
} finally {
    $lock.ReleaseMutex()
    $lock.Dispose()
    [IO.File]::WriteAllText(${psLiteral(marker)}, 'released')
}
`,
    )

    await assert.rejects(
      execute(
        'powershell.exe',
        [
          '-NoProfile',
          '-File',
          join(root, 'scripts/windows-native-installer.ps1'),
          '-Action',
          'Install',
          '-Workspace',
          workspace,
          '-ConfigDirectory',
          join(directory, 'private'),
          '-ProgressDirectory',
          progress,
          '-CompletionFile',
          completion,
          '-ResultFile',
          join(progress, 'error.txt'),
        ],
        { windowsHide: true, env: environment, timeout: 20000 },
      ),
      (error) => error.code === 1,
    )

    assert.equal(
      existsSync(marker),
      true,
      'The completion handoff must follow worker exit and mutex release',
    )

    assert.equal(
      readFileSync(completion, 'utf16le').replace(new RegExp('^\\uFEFF'), ''),
      '1',
    )
  } finally {
    const deadline = Date.now() + 7000

    while (!existsSync(marker) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }

    removeFixture(directory)
  }
})
