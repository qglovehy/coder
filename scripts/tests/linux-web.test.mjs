import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  copyFileSync,
  rmSync,
  realpathSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUninstallPlan } from '../uninstall-core.mjs'
import { startUninstaller } from '../uninstall-server.mjs'

test('Linux 入口代理网页，卸载需要密钥激活，取消不停止网页', async (context) => {
  const root = mkdtempSync(
    join(realpathSync(tmpdir()), 'coder-linux-web-test-'),
  )
  const workspace = join(root, 'app')
  const directory = join(root, 'config')
  const home = join(root, 'home')
  const staging = join(
    realpathSync(tmpdir()),
    'coder-uninstall-' + randomUUID(),
  )

  for (const path of [join(workspace, 'scripts'), directory, home, staging]) {
    mkdirSync(path, { recursive: true })
  }

  context.after(() => {
    rmSync(root, { recursive: true, force: true })

    rmSync(staging, { recursive: true, force: true })
  })

  writeFileSync(join(workspace, 'package.json'), '{"name":"coder"}')

  writeFileSync(join(workspace, 'Start-CodeR.command'), '')

  writeFileSync(join(workspace, 'scripts/delivery-files.json'), '[]')

  for (const [from, to] of [
    ['uninstall.html', 'index.html'],
    ['uninstall.js', 'uninstall.js'],
    ['installer.css', 'installer.css'],
    ['theme.js', 'theme.js'],
  ]) {
    copyFileSync(
      new URL('../installer/' + from, import.meta.url),
      join(staging, to),
    )
  }
  const upstream = createServer((_request, response) =>
    response.end('CodeR fixture'),
  )

  upstream.listen(0, '127.0.0.1')

  await once(upstream, 'listening')

  context.after(() => upstream.close())
  const reservation = createServer()

  reservation.listen(0, '127.0.0.1')

  await once(reservation, 'listening')
  const port = reservation.address().port

  await new Promise((ready) => reservation.close(ready))

  writeFileSync(
    join(staging, 'plan.json'),
    JSON.stringify({
      ...createUninstallPlan(workspace, directory, home),
      gateway: {
        port,
        webPort: upstream.address().port,
        agentPort: 8787,
        secret: 'fixture-key',
      },
    }),
  )
  let calls = 0
  const app = await startUninstaller({
    staging,
    openBrowser: false,
    cleanup: () => {},
    uninstall: async (_plan, keepConfig, _platform, progress) => {
      calls++

      assert.equal(keepConfig, true)

      progress('completed', 'fixture completed')
    },
  })

  context.after(() => app.dispose())

  assert.equal(await (await fetch(app.origin)).text(), 'CodeR fixture')

  assert.equal(
    (await fetch(app.origin)).headers.get('content-security-policy'),
    null,
  )

  assert.equal(
    (await fetch(app.origin + '/__coder/uninstall/state')).status,
    403,
  )

  assert.equal(
    (await fetch(app.origin + '/__coder/prepare-uninstall', { method: 'POST' }))
      .status,
    403,
  )
  const maintenance = { Authorization: 'Bearer fixture-key' }

  assert.equal(
    (
      await fetch(app.origin + '/__coder/prepare-uninstall', {
        method: 'POST',
        headers: { ...maintenance, Origin: app.origin },
      })
    ).status,
    403,
  )
  const activate = async () =>
    (
      await fetch(app.origin + '/__coder/prepare-uninstall', {
        method: 'POST',
        headers: maintenance,
      })
    ).json()
  let entry = await activate()
  let headers = { 'X-CodeR-Uninstall': entry.url.split('#')[1] }

  assert.match(
    await (await fetch(app.origin + '/__coder/uninstall/')).text(),
    new RegExp('src="\\/__coder\\/uninstall\\/'),
  )

  await fetch(app.origin + '/__coder/uninstall/close', {
    method: 'POST',
    headers,
  })

  assert.equal(calls, 0)

  assert.equal(await (await fetch(app.origin)).text(), 'CodeR fixture')

  assert.equal(
    (await fetch(app.origin + '/__coder/uninstall/state', { headers })).status,
    403,
  )

  entry = await activate()

  headers = { 'X-CodeR-Uninstall': entry.url.split('#')[1] }

  assert.equal(
    (
      await fetch(app.origin + '/__coder/uninstall/uninstall', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ keepConfig: true }),
      })
    ).status,
    202,
  )

  await new Promise((ready) => setImmediate(ready))

  assert.equal(
    (
      await (
        await fetch(app.origin + '/__coder/uninstall/state', { headers })
      ).json()
    ).status,
    'completed',
  )

  assert.equal(calls, 1)
})
