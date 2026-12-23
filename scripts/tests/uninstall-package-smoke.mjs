import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

// 本脚本只接受测试专用临时目录下的真实解压包，永远不能对用户的正式安装运行。
const workspace = realpathSync(resolve(process.argv[2]))
const parent = realpathSync(tmpdir())

if (
  !workspace.startsWith(parent + sep) ||
  !workspace.includes('coder-package-uninstall-smoke-')
) {
  throw new Error(
    'Package smoke test requires its own temporary extracted package.',
  )
}
const metadata = JSON.parse(
  readFileSync(join(workspace, 'package.json'), 'utf8'),
)

assert.ok(['coder', 'coder-release'].includes(metadata.name))
const fixture = join(parent, 'coder-package-uninstall-smoke-' + randomUUID())
const configuration = join(fixture, '.coder')
const desktop = join(fixture, 'desktop')
const startup = join(fixture, 'startup')

mkdirSync(configuration, { recursive: true })

mkdirSync(desktop)

mkdirSync(startup)

writeFileSync(join(configuration, 'fixture.txt'), 'isolated-test-only')
const { prepareUninstaller } = await import(
  pathToFileURL(join(workspace, 'scripts/uninstall.mjs')).href
)
let app

try {
  app = await prepareUninstaller(workspace, configuration, {
    openBrowser: false,
    elevateWindows: false,
    systemDirectories: { desktop, startup },
  })
  const headers = {
    'X-CodeR-Uninstall': app.token,
    'Content-Type': 'application/json',
  }
  const page = await fetch(app.origin).then((response) => response.text())

  assert.match(page, new RegExp('id="keep-config"'))

  assert.equal(
    (
      await fetch(app.origin + '/uninstall', {
        method: 'POST',
        headers,
        body: '{"keepConfig":false}',
      })
    ).status,
    202,
  )
  let state

  for (let attempt = 0; attempt < 600; attempt++) {
    state = await fetch(app.origin + '/state', { headers }).then((response) =>
      response.json(),
    )

    if (['completed', 'failed'].includes(state.status)) {
      break
    }

    await new Promise((ready) => setTimeout(ready, 200))
  }

  assert.equal(state.status, 'completed', state.detail)

  assert.equal(existsSync(workspace), false)

  assert.equal(existsSync(configuration), false)

  await fetch(app.origin + '/close', { method: 'POST', headers })

  for (let attempt = 0; attempt < 400 && existsSync(app.staging); attempt++) {
    await new Promise((ready) => setTimeout(ready, 100))
  }

  assert.equal(existsSync(app.staging), false)

  console.log(
    metadata.name +
      ': unpacked uninstaller, configuration deletion and self cleanup passed.',
  )
} finally {
  if (app) {
    try {
      await fetch(app.origin + '/close', {
        method: 'POST',
        headers: { 'X-CodeR-Uninstall': app.token },
        signal: AbortSignal.timeout(1000),
      })
    } catch {
      // 卸载成功时一次性服务已经关闭。
    }
  }

  if (resolve(fixture).startsWith(parent + sep)) {
    rmSync(fixture, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    })
  }
}
