import assert from 'node:assert/strict'
import test from 'node:test'
import {
  codexLoginCallbackUrl,
  codexLoginRedirect,
} from '../src/codex/CodexLoginCallback'

const redirect = 'http://127.0.0.1:1455/auth/callback'
const authorization =
  'https://auth.openai.com/oauth/authorize?state=fixture-state&redirect_uri=' +
  encodeURIComponent(redirect)
const callback = redirect + '?code=private-code&state=fixture-state'

test('回调只能交给当前官方登录的回环端口，忽略额外跳转参数', () => {
  const target = codexLoginCallbackUrl(authorization, {
    callbackUrl:
      callback + '&next=https%3A%2F%2Fevil.example&scope=private-scope',
  })

  assert.equal(target.href, callback)

  assert.equal(codexLoginRedirect(authorization).state, 'fixture-state')
})

for (const value of [
  'https://evil.example/auth/callback?code=private-code&state=fixture-state',
  'http://127.0.0.1:1457/auth/callback?code=private-code&state=fixture-state',
  'http://127.0.0.1:1455/cancel?code=private-code&state=fixture-state',
  'http://user:password@127.0.0.1:1455/auth/callback?code=private-code&state=fixture-state',
  callback + '#fragment',
  callback + '&state=duplicate',
  callback + '&code=duplicate',
  callback.replace('fixture-state', 'other-account'),
  callback.replace('code=private-code', 'code='),
  callback + '&error=access_denied',
  callback + '\ncommand',
  'not-a-url',
  'x'.repeat(16385),
]) {
  test('拒绝不属于本次登录或畸形的回调 ' + value.slice(0, 90), () => {
    assert.throws(() =>
      codexLoginCallbackUrl(authorization, { callbackUrl: value }),
    )
  })
}

test('拒绝混合参数与非回环的 CLI 回调声明', () => {
  for (const payload of [
    null,
    {},
    { authorizationCode: 'code' },
    { callbackUrl: callback, command: 'extra' },
  ]) {
    assert.throws(() => codexLoginCallbackUrl(authorization, payload))
  }

  for (const value of [
    'https://evil.example/authorize?state=fixture-state&redirect_uri=' +
      encodeURIComponent(redirect),
    'https://auth.openai.com/oauth/authorize?state=fixture-state&redirect_uri=https://evil.example/callback',
    authorization + '&state=duplicate',
    authorization + '&redirect_uri=' + encodeURIComponent(redirect),
    authorization.replace('state=fixture-state&', ''),
    authorization.replace(
      encodeURIComponent(redirect),
      encodeURIComponent('http://127.0.0.1:22/auth/callback'),
    ),
  ]) {
    assert.throws(() => codexLoginRedirect(value))
  }
})
