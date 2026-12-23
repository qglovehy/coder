import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { getGlobalDispatcher, setGlobalDispatcher } from 'undici'
import { DesktopProxy } from '../src/services/DesktopProxy'

const binary = process.env.CODER_TEST_MIHOMO

test(
  '内置桌面代理用真实 Mihomo 校验、恢复、切换节点，并将 CLI 请求发往所选节点',
  {
    skip: !binary,
  },
  async (context) => {
    const directory = mkdtempSync(join(tmpdir(), 'coder-desktop-proxy-'))
    const upstream = createServer()

    upstream.on('connect', (_request, socket) => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')

      socket.once('data', () => {
        socket.end(
          'HTTP/1.1 200 OK\r\nContent-Length: 9\r\nConnection: close\r\n\r\nvia-proxy',
        )
      })
    })
    const dispatcher = getGlobalDispatcher()
    const installing = new DesktopProxy(binary, () => directory)
    const running = new DesktopProxy(binary, () => directory)

    context.after(async () => {
      running.stop()
      const proxyDispatcher = getGlobalDispatcher()

      setGlobalDispatcher(dispatcher)

      if (proxyDispatcher !== dispatcher) {
        await proxyDispatcher.destroy()
      }

      upstream.close()

      rmSync(directory, { recursive: true, force: true })
    })

    await new Promise<void>((ready) => upstream.listen(0, '127.0.0.1', ready))
    const address = upstream.address()

    assert.ok(address && typeof address === 'object')

    assert.equal((await installing.status()).enabled, false)

    assert.equal(
      (
        await installing.configure({
          enabled: true,
          file: {
            name: 'local.yml',
            content: JSON.stringify({
              proxies: [
                {
                  name: 'Local',
                  type: 'http',
                  server: '127.0.0.1',
                  port: address.port,
                },
              ],
            }),
          },
        })
      ).restartRequired,
      true,
    )

    await assert.rejects(
      installing.configure({
        enabled: true,
        file: { name: 'invalid.yml', content: 'proxies: []' },
      }),
    )

    assert.equal((await installing.status()).fileName, 'local.yml')

    const environment = {
      ...process.env,
      NO_PROXY: 'corp.test',
      no_proxy: 'corp.test',
    }

    await running.start(environment)

    assert.equal((await running.status()).restartRequired, undefined)

    assert.deepEqual((await running.status()).nodes, ['Auto', 'Local'])

    assert.equal(
      (await running.select({ name: 'Local' })).selectedNode,
      'Local',
    )

    assert.ok(environment.NO_PROXY.includes('corp.test'))

    assert.ok(environment.NO_PROXY.includes('127.0.0.1'))

    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        '-e',
        "fetch('http://coder-proxy-fixture.invalid').then(async (response) => console.log(await response.text()))",
      ],
      { env: environment, timeout: 5000, windowsHide: true },
    )

    assert.equal(stdout.trim(), 'via-proxy')

    assert.equal(
      (await running.configure({ enabled: false, useSavedFile: true }))
        .restartRequired,
      true,
    )

    assert.ok(existsSync(join(directory, 'clash/config.json')))
  },
)
