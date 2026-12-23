import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { EventEmitter } from 'node:events'
import type { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { HeadlessLogin } from '../src/services/HeadlessLogin'

for (const [provider, url] of [
  ['claude', 'https://claude.ai/oauth'],
  ['gemini', 'https://accounts.google.com/authorize'],
] as const) {
  test(
    provider + ' 登录取消可立即重试，旧进程退出不影响新登录',
    async (context) => {
      const processes = Array.from({ length: 2 }, () =>
        Object.assign(new EventEmitter(), {
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          stderr: new PassThrough(),
        }),
      )
      let count = 0
      const login = new HeadlessLogin(
        provider,
        { cliDirectory: tmpdir(), environment: {} },
        () => [provider],
        (() => processes[count++]) as unknown as typeof spawn,
      )

      context.after(() => login.close())
      const first = login.login()

      assert.equal(first, login.login())

      login.close()
      const next = login.login()

      assert.equal(count, 2)

      await assert.rejects(first, new RegExp('已取消'))

      processes[0].emit('close', 1)

      assert.equal(next, login.login())

      processes[1].stdout.write('https://example.org/authorize ')

      assert.equal(login.read()?.authorizationUrl, undefined)

      processes[1].stdout.write(url + ' ')

      assert.equal((await next).authorizationUrl, url)

      login.close()

      assert.equal(login.read(), undefined)
    },
  )
}
