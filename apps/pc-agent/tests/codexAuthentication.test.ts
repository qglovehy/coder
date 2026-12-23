import assert from 'node:assert/strict'
import test from 'node:test'
import { CodexRpcClient } from '../src/codex/CodexRpcClient'
import { CodexAuthentication } from '../src/codex/CodexAuthentication'
import { Writable } from 'node:stream'
import { createServer } from 'node:http'

/** 提供不接触真实凭据和网络的 Codex 授权协议。 */
class AuthenticationRpc extends CodexRpcClient {
  account: unknown = null
  requiresAuth = true
  starts = 0
  logouts = 0
  cancelled: unknown[] = []
  logoutFailure = false
  authUrl =
    'https://auth.openai.com/oauth/authorize?state=test-state&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback'

  /** 返回当前账号或模拟官方浏览器登录信息，不启动真实登录。
   * @param method 被调用的账号接口。
   * @param params 要求的登录方式或刷新策略。
   */
  override async request<T>(method: string, params?: unknown): Promise<T> {
    if (method === 'account/login/cancel') {
      this.cancelled.push(params)

      return {} as T
    }

    if (method === 'account/logout') {
      assert.equal(params, null)

      this.logouts++

      if (this.logoutFailure) {
        throw new Error('退出服务不可用')
      }

      this.account = null

      return {} as T
    }

    if (method === 'account/read') {
      assert.deepEqual(params, { refreshToken: false })

      return {
        account: this.account,
        requiresOpenaiAuth: this.requiresAuth,
      } as T
    }

    assert.equal(method, 'account/login/start')

    assert.deepEqual(params, { type: 'chatgpt' })

    this.starts++

    return {
      loginId: 'test-login',
      authUrl: this.authUrl,
      verificationUrl: 'https://auth.openai.com/codex/device',
      userCode: 'TEST-1234',
      accessToken: 'private-test-token',
    } as T
  }
}

test('Linux 返回普通网页登录地址并允许回填回调，无需 SSH、服务器浏览器或设备码', async () => {
  const rpc = new AuthenticationRpc()
  const auth = new CodexAuthentication(
    rpc,
    undefined,
    async () => assert.fail('Linux desktop'),
    'linux',
  )
  const state = await auth.login()

  assert.equal(state.state, 'pending')

  assert.equal(state.loginTarget, 'browser')

  assert.equal(state.authorizationUrl, rpc.authUrl)

  assert.equal(state.userCode, undefined)

  assert.equal(state.authorizationCallbackRequired, true)

  assert.equal(state.message, undefined)

  assert.equal('accessToken' in state, false)

  await auth.login()

  assert.equal((await auth.read()).authorizationUrl, state.authorizationUrl)

  assert.equal(rpc.starts, 1)

  rpc.account = { type: 'chatgpt' }

  rpc.emit('notification', 'account/login/completed', {
    loginId: 'test-login',
    success: true,
  })

  assert.deepEqual(await auth.read(), { state: 'authenticated' })

  assert.deepEqual(await auth.logout(), {
    state: 'required',
    loginTarget: 'browser',
  })
})

for (const mode of [
  'success',
  'streamedSuccess',
  'providerFailure',
  'pending',
  'rejected',
  'redirect',
  'abort',
] as const) {
  test(
    'Linux 回调交接 ' + mode + ' 经过真实回环 HTTP，保留官方登录状态且不重放',
    { timeout: 5000 },
    async (context) => {
      const rpc = new AuthenticationRpc()
      const requests: string[] = []
      let received!: () => void
      const entered = new Promise<void>((resolve) => {
        received = resolve
      })
      const server = createServer((request, response) => {
        requests.push(request.url!)

        if (request.url?.startsWith('/auth/callback?')) {
          received()

          if (mode === 'abort') {
            return
          }

          if (mode === 'providerFailure') {
            rpc.emit('notification', 'account/login/completed', {
              loginId: 'test-login',
              success: false,
              error:
                'Token exchange failed: server returned status 403 Forbidden; code=private-code',
            })

            response.end('<html>Authentication failed</html>')

            return
          }

          response
            .writeHead(mode === 'rejected' ? 400 : 302, {
              Location:
                mode === 'redirect'
                  ? 'http://evil.example/success?token=private-token'
                  : 'http://localhost:' +
                    port +
                    '/success?access_token=private-token',
            })
            .end()
        } else {
          assert.equal(request.url, '/success')

          if (mode === 'success' || mode === 'streamedSuccess') {
            response.on('finish', () => {
              rpc.account = { type: 'chatgpt' }

              rpc.emit('notification', 'account/login/completed', {
                loginId: 'test-login',
                success: true,
              })
            })
          }

          if (mode === 'streamedSuccess') {
            response.on('close', () => {
              if (!response.writableFinished) {
                rpc.emit('notification', 'account/login/completed', {
                  loginId: 'test-login',
                  success: false,
                  error: 'Login success response interrupted',
                })
              }
            })

            response.write('<html>')
            const finish = setTimeout(() => response.end('</html>'), 50)

            context.after(() => clearTimeout(finish))

            return
          }

          response.end('done')
        }
      })

      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      )
      const port = (server.address() as { port: number }).port

      context.after(async () => {
        server.closeAllConnections()

        await new Promise<void>((resolve) => server.close(() => resolve()))
      })

      const redirect = 'http://127.0.0.1:' + port + '/auth/callback'

      rpc.authUrl =
        'https://auth.openai.com/oauth/authorize?state=test-state&redirect_uri=' +
        encodeURIComponent(redirect)
      const auth = new CodexAuthentication(
        rpc,
        undefined,
        async () => assert.fail('Linux desktop'),
        'linux',
      )

      await auth.login()

      assert.throws(
        () =>
          auth.configure({
            callbackUrl: redirect + '?code=private-code&state=other-account',
          }),
        new RegExp('不匹配'),
      )

      assert.equal(requests.length, 0)
      const payload = {
        callbackUrl: redirect + '?code=private-code&state=test-state',
      }
      const submitted = auth.configure(payload)
      const result = submitted.then(
        (state) => ({ state }),
        (error: Error) => ({ error }),
      )

      assert.throws(() => auth.configure(payload), new RegExp('正在提交'))

      await entered

      if (mode === 'abort') {
        assert.equal((await auth.logout()).state, 'required')
      }

      const outcome = await result

      assert.equal(
        'error' in outcome,
        ['rejected', 'redirect', 'abort'].includes(mode),
      )

      if ('error' in outcome) {
        assert.ok(['rejected', 'redirect', 'abort'].includes(mode))

        assert.ok(!outcome.error.message.includes('private-'))
      } else {
        assert.equal(
          outcome.state.state,
          mode === 'success' || mode === 'streamedSuccess'
            ? 'authenticated'
            : mode === 'providerFailure'
              ? 'required'
              : 'pending',
        )

        assert.ok(!JSON.stringify(outcome.state).includes('private-'))

        if (mode === 'providerFailure') {
          assert.match(outcome.state.message!, new RegExp('HTTP 403'))

          assert.doesNotMatch(outcome.state.message!, new RegExp('过期'))
        }
      }

      assert.equal(
        requests.filter((url) => url.startsWith('/auth/callback?')).length,
        1,
      )

      if (
        mode === 'success' ||
        mode === 'streamedSuccess' ||
        mode === 'pending'
      ) {
        assert.deepEqual(requests, [
          '/auth/callback?code=private-code&state=test-state',
          '/success',
        ])

        assert.throws(() => auth.configure(payload), new RegExp('没有等待'))
      }
    },
  )
}

test('两个 Codex 账号分别登录与退出，不清除另一个进程的认证和待登录状态', async () => {
  const primaryRpc = new AuthenticationRpc()
  const secondaryRpc = new AuthenticationRpc()
  const primary = new CodexAuthentication(primaryRpc, undefined, async () => {})
  const secondary = new CodexAuthentication(
    secondaryRpc,
    undefined,
    async () => {},
  )

  primaryRpc.account = { type: 'chatgpt', id: 'primary-account' }

  assert.equal((await primary.read()).state, 'authenticated')

  assert.equal((await secondary.read()).state, 'required')

  assert.equal((await secondary.login()).state, 'pending')

  assert.equal((await primary.read()).state, 'authenticated')

  secondaryRpc.account = { type: 'chatgpt', id: 'secondary-account' }

  assert.equal((await secondary.read()).state, 'authenticated')

  await secondary.logout()

  assert.equal((await secondary.read()).state, 'required')

  assert.equal((await primary.read()).state, 'authenticated')

  assert.equal(primaryRpc.logouts, 0)

  await secondary.login()

  await primary.logout()

  assert.equal((await secondary.read()).state, 'pending')
})

test('Codex 在电脑浏览器登录，重复点击复用登录页，远端不接收网址、设备码或凭据', async () => {
  const rpc = new AuthenticationRpc()
  const opened: string[] = []
  const service = new CodexAuthentication(rpc, undefined, async (url) => {
    opened.push(url)
  })

  assert.deepEqual(await service.read(), { state: 'required' })
  const [first, duplicate] = await Promise.all([
    service.login(),
    service.login(),
  ])

  assert.deepEqual(first, duplicate)

  assert.deepEqual(first, {
    state: 'pending',
    loginTarget: 'computer',
    pollIntervalMs: 3000,
  })

  assert.equal((await service.login()).state, 'pending')

  assert.deepEqual(opened, [rpc.authUrl, rpc.authUrl])

  assert.equal(rpc.starts, 1)

  rpc.account = { type: 'chatgpt', accessToken: 'private-token' }

  rpc.emit('notification', 'account/login/completed', {
    loginId: 'test-login',
    success: true,
  })

  assert.deepEqual(await service.read(), { state: 'authenticated' })
})

for (const [error, expected] of [
  [
    'Token exchange failed: server returned status 403 Forbidden',
    new RegExp('交换登录凭据失败（HTTP 403）'),
  ],
  ['Token exchange failed: connection refused', new RegExp('交换登录凭据失败')],
  ['Persist error: permission denied private-path', new RegExp('凭据保存失败')],
  [
    'Workspace restriction error: workspace not allowed',
    new RegExp('工作区登录限制'),
  ],
  ['State mismatch', new RegExp('回调与当前 CLI 不匹配')],
  ['invalid_grant private-code', new RegExp('授权码被拒绝')],
  ['Login was not completed', new RegExp('取消或中断')],
  ['Login timed out', new RegExp('请求超时')],
  ['Authorization expired', new RegExp('授权已失效')],
  ['unknown private-token', new RegExp('查看代理登录日志')],
  [null, new RegExp('查看代理登录日志')],
] as const) {
  test(
    'Codex 登录失败区分真实原因且不泄露原始凭据：' + expected.source,
    async () => {
      const rpc = new AuthenticationRpc()
      const auth = new CodexAuthentication(
        rpc,
        undefined,
        async () => {},
        'linux',
      )

      await auth.login()

      rpc.emit('notification', 'account/login/completed', {
        loginId: 'test-login',
        success: false,
        error,
      })
      const state = await auth.read()

      assert.equal(state.state, 'required')

      assert.equal(state.loginTarget, 'browser')

      assert.match(state.message!, expected)

      assert.ok(!state.message!.includes('private-'))

      if (!new RegExp('expired', 'i').test(error || '')) {
        assert.doesNotMatch(state.message!, new RegExp('过期|已失效'))
      }

      assert.equal((await auth.login()).state, 'pending')

      assert.equal(rpc.starts, 2)
    },
  )
}

test('Codex 授权失败允许重试；无需 OpenAI 授权的自定义提供商不误报未登录', async () => {
  const rpc = new AuthenticationRpc()
  const service = new CodexAuthentication(rpc, undefined, async () => {})

  await service.login()

  rpc.emit('notification', 'account/login/completed', {
    loginId: 'other-login',
    success: false,
  })

  assert.equal((await service.read()).state, 'pending')

  rpc.emit('notification', 'account/login/completed', {
    loginId: 'test-login',
    success: false,
  })

  assert.equal((await service.read()).state, 'required')

  await service.login()

  assert.equal(rpc.starts, 2)

  rpc.requiresAuth = false

  assert.deepEqual(await service.read(), { state: 'authenticated' })
})

test('Codex 外部登出后不沿用常驻进程的账号缓存，重新授权后恢复登录', async () => {
  const rpc = new AuthenticationRpc()

  rpc.account = { type: 'chatgpt' }
  let locallyLoggedIn = false
  const service = new CodexAuthentication(
    rpc,
    async () => locallyLoggedIn,
    async () => {},
  )

  assert.deepEqual(await service.read(), { state: 'required' })

  assert.equal((await service.login()).state, 'pending')

  assert.equal((await service.read()).state, 'pending')

  locallyLoggedIn = true

  assert.deepEqual(await service.read(), { state: 'authenticated' })

  locallyLoggedIn = false

  rpc.requiresAuth = false

  assert.deepEqual(await service.read(), { state: 'authenticated' })
})

test('Codex 本地登录复核失败时保留错误，不将未知状态视为已登录', async () => {
  const rpc = new AuthenticationRpc()

  rpc.account = { type: 'chatgpt' }
  const service = new CodexAuthentication(rpc, async () => {
    throw new Error('本地 CLI 不可用')
  })

  await assert.rejects(service.read(), new RegExp('本地 CLI 不可用'))
})

test('电脑浏览器打开失败仍保留登录流程，重试只重新打开网页', async () => {
  const rpc = new AuthenticationRpc()
  let failed = true
  const service = new CodexAuthentication(rpc, undefined, async () => {
    if (failed) {
      throw new Error('默认浏览器不可用')
    }
  })

  assert.match(
    (await service.login()).message!,
    new RegExp('无法打开电脑浏览器'),
  )

  assert.equal((await service.read()).state, 'pending')

  failed = false

  assert.equal((await service.login()).message, undefined)

  assert.equal(rpc.starts, 1)
})

test('Codex 拒绝打开非官方登录地址', async () => {
  const rpc = new AuthenticationRpc()

  rpc.authUrl = 'https://attacker.invalid/oauth/authorize'
  let opened = false
  const service = new CodexAuthentication(rpc, undefined, async () => {
    opened = true
  })

  await assert.rejects(service.login(), new RegExp('无效授权地址'))

  assert.equal(opened, false)
})

test('Codex 退出清除账号并合并重复请求，失败可重试，之后可重新登录', async () => {
  const rpc = new AuthenticationRpc()

  rpc.account = { type: 'chatgpt' }

  const service = new CodexAuthentication(rpc, undefined, async () => {})

  rpc.logoutFailure = true

  await assert.rejects(service.logout(), new RegExp('退出服务不可用'))

  assert.deepEqual(await service.read(), { state: 'authenticated' })

  rpc.logoutFailure = false

  const first = service.logout()

  assert.equal(first, service.logout())

  assert.deepEqual(await first, { state: 'required' })

  assert.equal(rpc.logouts, 2)

  assert.deepEqual(await service.read(), { state: 'required' })

  assert.equal((await service.login()).state, 'pending')

  assert.deepEqual(await service.logout(), { state: 'required' })

  assert.deepEqual(rpc.cancelled, [{ loginId: 'test-login' }])

  rpc.emit('notification', 'account/login/completed', {
    loginId: 'test-login',
    success: true,
  })

  assert.deepEqual(await service.read(), { state: 'required' })
})

test('Codex 退出后仍有本地凭据时明确失败', async () => {
  const rpc = new AuthenticationRpc()
  const service = new CodexAuthentication(rpc, async () => true)

  await assert.rejects(service.logout(), new RegExp('退出未完成'))
})

test('Codex 退出实际 RPC 使用空参数而不是对象，符合官方 account/logout 协议', async () => {
  const rpc = new CodexRpcClient()
  const methods: string[] = []

  rpc.attachInput(
    new Writable({
      /** 检查实际发送的 JSON，并同步模拟服务器响应。
       * @param chunk RPC 写入的协议行。
       * @param _encoding 流编码。
       * @param done 当前写入的完成回调。
       */
      write(chunk, _encoding, done) {
        const request = JSON.parse(String(chunk))

        methods.push(request.method)

        if (request.method === 'account/logout') {
          assert.equal(request.params, null)
        } else {
          assert.equal(request.method, 'account/read')
        }

        rpc.handleLine(
          JSON.stringify({
            id: request.id,
            result:
              request.method === 'account/read'
                ? { account: null, requiresOpenaiAuth: true }
                : {},
          }),
        )

        done()
      },
    }),
  )

  assert.deepEqual(await new CodexAuthentication(rpc).logout(), {
    state: 'required',
  })

  assert.deepEqual(methods, ['account/logout', 'account/read'])
})
