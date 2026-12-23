import assert from 'node:assert/strict'
import test from 'node:test'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  lstatSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { macStartup, macStartupDefinition } from '../agent-startup-mac.mjs'

/** Replace every native command with an isolated launchd fixture, without prompting or changing system jobs.
 * @param context Test cleanup lifecycle.
 */
function fixture(context) {
  const root = mkdtempSync(join(tmpdir(), 'coder-mac-startup-test-'))
  const calls = []
  const state = {
    loaded: false,
    disabled: false,
    cancelled: false,
    failLoad: false,
    consoleUser: 'fixture',
  }
  const options = {
    workspace: join(root, "中文 CodeR's & App"),
    directory: join(root, 'private'),
    nodePath: join(root, 'runtime/node'),
    codexHome: join(root, 'private/cli/codex'),
    launchDaemonsDirectory: join(root, "LaunchDaemons's & fixture"),
    user: { uid: 501, username: 'fixture', homedir: join(root, 'user') },
    inspect: (file) => {
      const stat = lstatSync(file)

      stat.uid = 0

      stat.mode &= ~0o022

      return stat
    },
    execute: async (program, args) => {
      calls.push({ program, args })

      if (program === '/usr/bin/stat') {
        return { stdout: state.consoleUser }
      }

      if (program === '/usr/bin/plutil') {
        return { stdout: readFileSync(job.file, 'utf8') }
      }

      if (program === '/bin/launchctl') {
        if (args[0] === 'print-disabled') {
          return { stdout: '"' + job.label + '" => ' + state.disabled }
        }

        if (!state.loaded) {
          throw Object.assign(new Error('fixture missing job'), {
            stderr: 'Could not find service in domain for system',
          })
        }

        return { stdout: 'fixture loaded job' }
      }

      assert.equal(program, '/usr/bin/osascript')

      if (state.cancelled) {
        throw new Error('fixture administrator cancelled')
      }
      const script = args[2]

      if (script.includes('/usr/bin/install')) {
        writeFileSync(job.file, JSON.stringify(job.definition))

        state.loaded = !state.failLoad

        state.disabled = false
      } else {
        rmSync(job.file)

        state.loaded = false
      }

      return { stdout: '' }
    },
  }
  const job = macStartupDefinition(options)

  mkdirSync(options.launchDaemonsDirectory)

  context.after(() => {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

    rmSync(root, { recursive: true, force: true })
  })

  return { options, job, state, calls }
}

test('Mac 使用系统域 LaunchDaemon，以普通用户在登录前启动，不存储口令或依赖桌面', (context) => {
  const { job, options } = fixture(context)
  const value = job.definition

  assert.equal(value.UserName, 'fixture')

  assert.equal(value.RunAtLoad, true)

  assert.deepEqual(value.KeepAlive, { SuccessfulExit: false })

  assert.deepEqual(value.ProgramArguments, [
    options.nodePath,
    join(options.workspace, 'scripts/first-start-mac.mjs'),
    '--services-only',
  ])

  assert.equal(value.EnvironmentVariables.HOME, options.user.homedir)

  assert.equal(value.EnvironmentVariables.CODER_CONFIG_DIR, options.directory)

  assert.equal(value.EnvironmentVariables.CODER_CODEX_HOME, options.codexHome)

  assert.match(job.xml, new RegExp('CodeR&apos;s &amp; App'))

  assert.doesNotMatch(
    job.xml,
    new RegExp('AGENT_TOKEN|auth\\.json|LaunchAgents|Aqua'),
  )

  assert.throws(
    () =>
      macStartupDefinition({
        ...options,
        user: { ...options.user, uid: 0, username: 'root' },
      }),
    new RegExp('不能以 root'),
  )
})

test('Mac 开启、真实状态读取及关闭形成闭环，关闭不停止已运行的代理', async (context) => {
  const { options, calls, job } = fixture(context)

  assert.equal((await macStartup('status', options)).enabled, false)

  assert.equal(calls.length, 0)
  const enabled = await macStartup('enable', options)

  assert.equal(enabled.enabled, true)

  assert.equal(enabled.mode, 'boot')

  assert.match(enabled.message, new RegExp('FileVault'))
  const script = calls.find((call) => call.program === '/usr/bin/osascript')

  assert.match(script.args[1], new RegExp('with administrator privileges'))

  assert.ok(script.args[2].includes('/bin/launchctl bootstrap system'))

  assert.ok(script.args[2].includes("'\"'\"'"))

  assert.doesNotMatch(
    script.args[2],
    new RegExp('sudo|kill|node .*first-start'),
  )

  assert.equal((await macStartup('status', options)).enabled, true)

  assert.equal((await macStartup('disable', options)).enabled, false)

  assert.equal(existsSync(job.file), false)
})

test('Mac 文件存在但未加载、被系统禁用或路径过期时，不显示已开启', async (context) => {
  const { options, job, state } = fixture(context)

  writeFileSync(job.file, JSON.stringify(job.definition))

  assert.equal((await macStartup('status', options)).enabled, false)

  state.loaded = true

  state.disabled = true

  assert.equal((await macStartup('status', options)).enabled, false)

  state.disabled = false

  writeFileSync(
    job.file,
    JSON.stringify({
      ...job.definition,
      ProgramArguments: [
        'old-node',
        ...job.definition.ProgramArguments.slice(1),
      ],
    }),
  )

  assert.equal((await macStartup('status', options)).enabled, false)

  assert.equal((await macStartup('enable', options)).enabled, true)
})

test('Mac 管理员取消、系统加载失败或未登录时保留真实状态并报错', async (context) => {
  const { options, state, job } = fixture(context)

  state.cancelled = true

  await assert.rejects(macStartup('enable', options), new RegExp('cancelled'))

  assert.equal(existsSync(job.file), false)

  state.cancelled = false

  state.failLoad = true

  await assert.rejects(macStartup('enable', options), new RegExp('状态未生效'))

  assert.equal((await macStartup('status', options)).enabled, false)

  state.consoleUser = 'root'

  await assert.rejects(
    macStartup('enable', options),
    new RegExp('已登录的桌面'),
  )
})

test('Mac 拒绝其他安装、其他用户或非文件配置，卸载只移除本安装的系统服务', async (context) => {
  const { options, job } = fixture(context)

  for (const change of [
    { UserName: 'another-user' },
    { WorkingDirectory: options.workspace + '-another' },
    {
      ProgramArguments: [
        options.nodePath,
        '/another/main.mjs',
        '--services-only',
      ],
    },
  ]) {
    writeFileSync(job.file, JSON.stringify({ ...job.definition, ...change }))

    await assert.rejects(
      macStartup('remove', options),
      new RegExp('其他安装或用户'),
    )

    assert.equal(existsSync(job.file), true)
  }

  rmSync(job.file)

  mkdirSync(job.file)

  await assert.rejects(macStartup('enable', options), new RegExp('权限不安全'))

  rmSync(job.file, { recursive: true })

  await macStartup('enable', options)

  await macStartup('remove', options)

  assert.equal(existsSync(job.file), false)
})
