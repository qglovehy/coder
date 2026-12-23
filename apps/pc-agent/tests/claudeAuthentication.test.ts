import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { ClaudeAuthentication } from '../src/claude/ClaudeAuthentication'
import type { ClaudeConfiguration } from '../src/claude/config'

/** 创建隔离的配置；仅使用模拟命令，不读取真实账号或启动官方程序。
 * @param context 测试清理上下文。
 */
function configuration(context: TestContext): ClaudeConfiguration {
  const directory = mkdtempSync(join(tmpdir(), 'coder-claude-auth-'))

  context.after(() => rmSync(directory, { recursive: true, force: true }))

  return {
    port: 8789,
    token: 'test-only',
    binary: process.execPath,
    binaryArgs: [],
    cliDirectory: join(directory, 'cli'),
    dataDirectory: join(directory, 'agent'),
    environment: { CLAUDE_BIN: process.execPath },
  }
}

test('Linux 只检查官方授权并返回终端说明，不发起 OAuth 或暴露授权码提交入口', async (context) => {
  const config = configuration(context)
  const calls: string[][] = []
  let loggedIn = false
  let opened = 0
  const auth = new ClaudeAuthentication(
    config,
    async (_binary, args) => {
      calls.push(args)

      return { stdout: JSON.stringify({ loggedIn }) }
    },
    async () => {
      opened++
    },
    'linux',
  )

  assert.equal('configure' in auth, false)
  const state = await auth.login()

  assert.equal(state.state, 'required')

  assert.equal(state.loginTarget, 'computer')

  assert.match(
    state.message || '',
    new RegExp('node apps/pc-agent/app/claude/login.mjs'),
  )

  assert.equal(state.authorizationUrl, undefined)

  assert.equal(state.authorizationCodeRequired, undefined)

  assert.equal(opened, 0)

  assert.deepEqual(calls, [['auth', 'status']])

  loggedIn = true

  assert.deepEqual(await auth.read(), { state: 'authenticated' })

  assert.equal(opened, 0)
})

test('Windows 和 macOS 继续打开官方登录终端，登录完成后恢复工作状态', async (context) => {
  for (const platform of ['win32', 'darwin'] as const) {
    const config = configuration(context)
    let opened = 0
    let loggedIn = false
    const auth = new ClaudeAuthentication(
      config,
      async () => ({ stdout: JSON.stringify({ loggedIn }) }),
      async () => {
        opened++
      },
      platform,
    )
    const [first, second] = await Promise.all([auth.login(), auth.login()])

    assert.equal(opened, 1)

    assert.deepEqual(first, second)

    assert.equal(first.state, 'pending')

    assert.equal(first.loginTarget, 'computer')

    loggedIn = true

    assert.deepEqual(await auth.read(), { state: 'authenticated' })

    assert.deepEqual(await auth.login(), { state: 'authenticated' })

    assert.equal(opened, 1)

    auth.close()
  }
})

test('授权结果无法解析时保留失败，不谎报登录成功', async (context) => {
  const auth = new ClaudeAuthentication(
    configuration(context),
    async () => ({ stdout: '{}' }),
    async () => {},
    'linux',
  )

  assert.equal((await auth.read()).state, 'unavailable')
})

test('环境变量凭据禁止网页退出时不执行任何命令，也不在错误中回显凭据', async (context) => {
  const config = configuration(context)

  config.environment.ANTHROPIC_API_KEY = 'secret-test-only'
  const auth = new ClaudeAuthentication(
    config,
    async () => {
      throw new Error('must not execute')
    },
    async () => {},
    'linux',
  )

  await assert.rejects(
    auth.logout(),
    (error: Error) =>
      error.message.includes('环境变量') &&
      !error.message.includes('secret-test-only'),
  )
})

test('Linux 通过官方命令退出，保留 CLI 配置目录并允许重新检查', async (context) => {
  const config = configuration(context)
  const calls: string[][] = []
  const auth = new ClaudeAuthentication(
    config,
    async (_binary, args, options) => {
      calls.push(args)

      assert.equal(options.cwd, config.cliDirectory)

      return { stdout: JSON.stringify({ loggedIn: false }) }
    },
    async () => {},
    'linux',
  )

  assert.equal((await auth.logout()).state, 'required')

  assert.deepEqual(calls, [
    ['auth', 'logout'],
    ['auth', 'status'],
  ])

  assert.equal((await auth.read()).loginTarget, 'computer')
})

test('官方退出失败时保留错误；退出后仍登录不得报成功', async (context) => {
  for (const loggedIn of [true, false]) {
    const auth = new ClaudeAuthentication(
      configuration(context),
      async (_binary, args) => {
        if (!loggedIn && args[1] === 'logout') {
          throw new Error('logout denied')
        }

        return { stdout: JSON.stringify({ loggedIn }) }
      },
      async () => {},
      'linux',
    )

    await assert.rejects(
      auth.logout(),
      new RegExp(loggedIn ? '退出未完成' : '退出失败'),
    )
  }
})

test('缺少 CLI 时不启动登录；官方未登录退出码和桌面打开错误保持可重试', async (context) => {
  const config = configuration(context)

  config.environment.CLAUDE_BIN = join(config.dataDirectory, 'missing')
  const missing = new ClaudeAuthentication(
    config,
    async () => {
      throw new Error('must not run')
    },
    async () => {
      throw new Error('must not open')
    },
    'linux',
  )

  assert.equal((await missing.login()).installRequired, true)

  config.environment.CLAUDE_BIN = process.execPath
  const auth = new ClaudeAuthentication(
    config,
    async () => {
      throw Object.assign(new Error('not logged in'), { code: 1 })
    },
    async () => {
      throw new Error('desktop denied')
    },
    'win32',
  )

  assert.equal((await auth.read()).state, 'required')

  await assert.rejects(auth.login(), new RegExp('无法打开电脑登录窗口'))

  await assert.rejects(auth.login(), new RegExp('无法打开电脑登录窗口'))
})
