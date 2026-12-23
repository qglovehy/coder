import assert from 'node:assert/strict'
import test from 'node:test'
import {
  cpSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'

test(
  'Windows 全量测试入口同时隔离 Node 测试与 PowerShell 测试的外部模块路径',
  { skip: process.platform !== 'win32' },
  (context) => {
    const root = mkdtempSync(join(tmpdir(), 'coder-test-runner-'))
    const scripts = join(root, 'scripts')
    const tests = join(scripts, 'tests')

    mkdirSync(tests, { recursive: true })

    context.after(() => {
      assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

      rmSync(root, { recursive: true, force: true })
    })

    cpSync(
      new URL('../test-all.mjs', import.meta.url),
      join(scripts, 'test-all.mjs'),
    )

    writeFileSync(
      join(root, 'npm.mjs'),
      `import {writeFileSync} from 'node:fs'; writeFileSync('workspace.json',JSON.stringify({modulePath:process.env.PSModulePath || process.env.PSMODULEPATH || ''}));`,
    )

    writeFileSync(
      join(tests, 'environment.test.mjs'),
      `import {writeFileSync} from 'node:fs'; writeFileSync('node.json',JSON.stringify({modulePath:process.env.PSModulePath || process.env.PSMODULEPATH || ''}));`,
    )

    writeFileSync(
      join(tests, 'environment.test.ps1'),
      `if ($env:PSModulePath -like '*coder-poisoned-module-path*') { throw 'External module path leaked' }
if (-not (Get-Command Get-FileHash -ErrorAction SilentlyContinue)) { throw 'Windows standard module is unavailable' }
[IO.File]::WriteAllText((Join-Path (Get-Location) 'powershell.txt'), 'ready')
`,
    )
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) =>
          name.toUpperCase() !== 'PSMODULEPATH' && name !== 'NODE_TEST_CONTEXT',
      ),
    )
    const result = spawnSync(
      process.execPath,
      [join(scripts, 'test-all.mjs')],
      {
        cwd: root,
        env: {
          ...env,
          npm_execpath: join(root, 'npm.mjs'),
          PSModulePath: 'C:\\coder-poisoned-module-path',
        },
        encoding: 'utf8',
        windowsHide: true,
      },
    )

    assert.equal(result.status, 0, result.stdout + result.stderr)

    assert.equal(
      JSON.parse(readFileSync(join(root, 'workspace.json'), 'utf8')).modulePath,
      '',
    )

    assert.equal(
      JSON.parse(readFileSync(join(root, 'node.json'), 'utf8')).modulePath,
      '',
    )

    assert.equal(readFileSync(join(root, 'powershell.txt'), 'utf8'), 'ready')
  },
)
