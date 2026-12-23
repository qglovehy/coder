import assert from 'node:assert/strict'
import test from 'node:test'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { grokLatestVersion, installGrokBinary } from '../src/grok/install'
import { grokBinary } from '../src/grok/config'
import { CliUpdates } from '../src/services/CliUpdates'

test('Grok 从官方稳定通道获取版本，主源失败后使用官方备用源', async () => {
  const urls: string[] = []
  const version = await grokLatestVersion(async (url) => {
    urls.push(String(url))

    return new Response(
      urls.length === 1 ? '<html>unavailable</html>' : '1.2.3\n',
    )
  })

  assert.equal(version, '1.2.3')

  assert.deepEqual(urls, [
    'https://x.ai/cli/stable',
    'https://storage.googleapis.com/grok-build-public-artifacts/cli/stable',
  ])
})

for (const [platform, arch, artifact] of [
  ['win32', 'x64', 'windows-x86_64.exe'],
  ['darwin', 'arm64', 'macos-aarch64'],
  ['linux', 'x64', 'linux-x86_64'],
]) {
  test(
    'Grok 原生安装下载正确平台并报告真实进度：' + platform,
    async (context) => {
      const directory = mkdtempSync(join(tmpdir(), 'grok-download-'))

      context.after(() => rmSync(directory, { recursive: true, force: true }))
      const urls: string[] = []
      const progress: (number | undefined)[] = []
      const binary = await installGrokBinary(directory, '1.2.3', {
        platform,
        arch,
        request: async (url) => {
          urls.push(String(url))

          return new Response('native-binary', {
            headers: { 'content-length': '13' },
          })
        },
        progress: (value) => progress.push(value),
      })

      assert.equal(urls[0], 'https://x.ai/cli/grok-1.2.3-' + artifact)

      assert.equal(readFileSync(binary, 'utf8'), 'native-binary')

      assert.equal(progress.at(-1), 99)
    },
  )
}

test('Grok 下载失败、截断响应和非法平台不留下伪安装', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'grok-download-failed-'))

  context.after(() => rmSync(directory, { recursive: true, force: true }))

  await assert.rejects(
    installGrokBinary(directory, '1.2.3', {
      platform: 'win32',
      arch: 'x64',
      request: async () =>
        new Response('short', { headers: { 'content-length': '100' } }),
    }),
    new RegExp('下载失败'),
  )

  assert.equal(existsSync(join(directory, 'grok.exe')), false)

  await assert.rejects(
    installGrokBinary(directory, '../bad', {
      platform: 'unknown',
      arch: 'x64',
    }),
    new RegExp('不支持'),
  )
})

for (const valid of [true, false]) {
  test(
    'Grok 一键安装' +
      (valid
        ? '验证成功后直接可登录，无需重启'
        : '验证失败保留配置和账号且可重试'),
    async (context) => {
      const directory = mkdtempSync(join(tmpdir(), 'grok-managed-install-'))

      context.after(() => rmSync(directory, { recursive: true, force: true }))
      const configuration = join(directory, 'agent.grok.env')
      const original = 'GROK_AGENT_PORT=8795\n'

      writeFileSync(configuration, original)
      const credential = join(directory, 'auth.json')

      writeFileSync(credential, 'private-account')
      let installs = 0
      const updates = new CliUpdates(
        directory,
        async () => (valid ? 'grok 1.2.3' : 'grok 0.0.1'),
        async () => '1.2.3',
        async (prefix, _version, options) => {
          installs++

          mkdirSync(prefix, { recursive: true })
          const binary = join(
            prefix,
            process.platform === 'win32' ? 'grok.exe' : 'grok',
          )

          writeFileSync(binary, 'native-fixture')

          options?.progress?.(50)

          return binary
        },
      )

      await updates.check('grok')
      const before = updates
        .status()
        .find((state) => state.provider === 'grok')!

      assert.equal(before.installable, true)

      updates.update('grok')

      assert.throws(() => updates.update('grok'), new RegExp('无可执行'))

      for (
        let index = 0;
        index < 100 &&
        updates
          .status()
          .some((state) => state.provider === 'grok' && state.updating);
        index++
      ) {
        await new Promise((resolve) => setImmediate(resolve))
      }
      const after = updates.status().find((state) => state.provider === 'grok')!

      assert.equal(installs, 1)

      assert.equal(after.installed, valid)

      assert.equal(after.restartRequired, false)

      assert.equal(readFileSync(credential, 'utf8'), 'private-account')

      if (valid) {
        assert.equal(after.error, '')

        assert.equal(after.progress, 100)

        assert.match(
          grokBinary({ CODER_CONFIG_DIR: directory, PATH: '' }).binary,
          new RegExp('cli-versions'),
        )
      } else {
        assert.match(after.error, new RegExp('校验失败'))

        assert.equal(readFileSync(configuration, 'utf8'), original)
      }
    },
  )
}
