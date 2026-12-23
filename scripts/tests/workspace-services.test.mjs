import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import {
  runStartupProcess,
  startWorkspaceServices,
} from '../start-workspace-services.mjs'

/** Create a private helper log and remove only this test's temporary directory.
 * @param context Test lifecycle for cleanup.
 */
function processFixture(context) {
  const directory = mkdtempSync(join(tmpdir(), 'coder-startup-process-'))
  const options = { cwd: directory, logFile: join(directory, 'helper.log') }

  context.after(async () => {
    await options.cleanup?.()

    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))

    await rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    })
  })

  return options
}

/** Quote a literal path in an isolated PowerShell fixture.
 * @param value Temporary file or executable path.
 */
function powershellLiteral(value) {
  return "'" + value.replaceAll("'", "''") + "'"
}

test(
  'Windows 启动器退出后立即返回，不等待后台服务继承的管道，也不终止服务',
  { skip: process.platform !== 'win32' },
  async (context) => {
    const options = processFixture(context)
    const script = join(options.cwd, 'start.ps1')
    const background = join(options.cwd, 'background.cjs')
    const record = join(options.cwd, 'pid.txt')

    options.cleanup = () => {
      if (existsSync(record)) {
        const pid = Number(readFileSync(record, 'utf8').trim())

        try {
          process.kill(pid)
        } catch (error) {
          assert.equal(error.code, 'ESRCH')
        }
      }
    }

    writeFileSync(background, 'setTimeout(() => {}, 30000)')

    writeFileSync(
      script,
      [
        "$ErrorActionPreference = 'Stop'",
        '$child = Start-Process -FilePath ' +
          powershellLiteral(process.execPath) +
          ' -ArgumentList ' +
          powershellLiteral('"' + background + '"') +
          ' -WindowStyle Hidden -RedirectStandardOutput ' +
          powershellLiteral(join(options.cwd, 'child.out.log')) +
          ' -RedirectStandardError ' +
          powershellLiteral(join(options.cwd, 'child.err.log')) +
          ' -PassThru',
        '[IO.File]::WriteAllText(' +
          powershellLiteral(record) +
          ', [string]$child.Id)',
        "Write-Output 'helper ready'",
      ].join('\r\n'),
    )
    const started = Date.now()

    await runStartupProcess(
      join(
        process.env.SystemRoot,
        'System32/WindowsPowerShell/v1.0/powershell.exe',
      ),
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script],
      { ...options, timeout: 15000 },
    )

    assert.ok(Date.now() - started < 10000, '不应等到启动超时才返回')

    assert.match(
      readFileSync(options.logFile, 'utf8'),
      new RegExp('helper ready'),
    )

    assert.doesNotThrow(() => {
      process.kill(Number(readFileSync(record, 'utf8').trim()), 0)
    })
  },
)

test('启动器非零退出保留日志并报错，不误报服务已就绪', async (context) => {
  const options = processFixture(context)

  await assert.rejects(
    runStartupProcess(
      process.execPath,
      ['-e', "console.error('fixture startup failure'); process.exit(7)"],
      options,
    ),
    new RegExp('exit code 7'),
  )

  assert.match(
    readFileSync(options.logFile, 'utf8'),
    new RegExp('fixture startup failure'),
  )
})

test('启动器超时或程序不存在时返回失败', async (context) => {
  const options = processFixture(context)

  await assert.rejects(
    runStartupProcess(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
      ...options,
      timeout: 1000,
    }),
    new RegExp('timed out'),
  )

  await assert.rejects(
    runStartupProcess(join(options.cwd, 'missing-program.exe'), [], options),
    { code: 'ENOENT' },
  )
})

/** Create isolated service options without launching processes or accessing account settings. */
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'coder-services-test-'))

  return {
    workspace: join(directory, 'workspace with spaces'),
    directory,
    nodePath: 'C:\\Node JS\\node.exe',
    codexHome: join(directory, 'private cli'),
    progressFile: join(directory, 'progress.json'),
    readConnection: async () => ({ port: 18787, token: 'fixture-only-token' }),
    probeAgent: async () => ({ running: false }),
  }
}

test('代理和网页同时启动，单个服务就绪不提前显示完成，参数保留路径和隐藏运行', async () => {
  const options = fixture()
  const entered = []
  const releases = new Map()
  const pending = startWorkspaceServices({
    ...options,
    runService: async (name, args) => {
      entered.push(name)

      assert.ok(args.includes('-WindowStyle') && args.includes('Hidden'))

      assert.ok(args.includes(options.nodePath))

      if (name === 'agent') {
        assert.ok(args.includes('-AgentOnly'))

        assert.ok(args.includes(options.codexHome))
      } else {
        assert.ok(
          args.includes('-NoBrowser') && args.includes('-ReuseExisting'),
        )
      }

      await new Promise((resolve) => releases.set(name, resolve))
    },
  })

  await new Promise((resolve) => setImmediate(resolve))

  assert.deepEqual(entered.sort(), ['agent', 'web'])

  releases.get('agent')()

  await new Promise((resolve) => setImmediate(resolve))
  const waiting = JSON.parse(readFileSync(options.progressFile, 'utf8'))

  assert.equal(waiting.step, 4)

  assert.match(waiting.detail, new RegExp('正在准备网页服务'))

  releases.get('web')()

  assert.deepEqual(await pending, { ready: true })

  assert.match(
    readFileSync(join(options.directory, 'logs/workspace-startup.log'), 'utf8'),
    new RegExp('all services ready in \\d+ms'),
  )
})

test('认证复用已运行的代理仍准备网页，不重启代理；显式重启不会跳过代理启动', async () => {
  const options = fixture()
  const starts = []
  const runService = async (service, args) => starts.push([service, args])

  await startWorkspaceServices({
    ...options,
    probeAgent: async () => ({ running: true }),
    runService,
  })

  assert.deepEqual(
    starts.map(([name]) => name),
    ['web'],
  )

  await startWorkspaceServices({
    ...options,
    restartAgent: true,
    probeAgent: async () => {
      throw new Error('显式重启不应复用')
    },
    runService,
  })

  assert.ok(
    starts.find(
      ([name, args]) => name === 'agent' && args.includes('-Restart'),
    ),
  )
})

test('安装未完成时暂停启动代理与网页', async (context) => {
  const { cwd } = processFixture(context)

  writeFileSync(join(cwd, '.coder-install.lock'), '{"pid":2147483646}')

  const result = await startWorkspaceServices({
    workspace: cwd,
    readConnection: async () => {
      assert.fail('安装未完成时不能读取代理配置')
    },
    runService: async () => {
      assert.fail('安装未完成时不能启动服务')
    },
  })

  assert.deepEqual(result, { paused: true })
})

test('一个服务失败时等待另一个启动结果，不误报全部就绪，也不停止健康服务', async () => {
  const options = fixture()
  let release
  let returned = false
  const pending = startWorkspaceServices({
    ...options,
    runService: async (service) => {
      if (service === 'agent') {
        throw new Error('代理启动失败')
      }

      await new Promise((resolve) => {
        release = resolve
      })
    },
  })
  const rejected = assert
    .rejects(pending, new RegExp('代理启动失败'))
    .then(() => {
      returned = true
    })

  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(returned, false)

  release()

  await rejected

  assert.equal(
    JSON.parse(readFileSync(options.progressFile, 'utf8')).status,
    'failed',
  )
})

test('配置归属验证失败时不启动或停止其他代理，同时允许网页独立完成', async () => {
  const starts = []

  await assert.rejects(
    startWorkspaceServices({
      ...fixture(),
      probeAgent: async () => {
        throw new Error('配置不匹配')
      },
      runService: async (service) => starts.push(service),
    }),
    new RegExp('配置不匹配'),
  )

  assert.deepEqual(starts, ['web'])
})
